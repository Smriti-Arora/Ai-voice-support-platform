"""Tools the support-ticket assistant can call.

Every tool is bound to one authenticated user and one DB session, so the
model can never read or modify another user's tickets. State-changing actions
(create, update, delete) enforce the same two-turn confirmation handshake
used by the appointment assistant.
"""

import logging

from langchain_core.tools import tool
from sqlalchemy.orm import Session

from app.agents.appointment_tools import CONFIRM_INSTRUCTION, ActionTracker
from app.models.ticket import SupportTicket
from app.models.user import User

logger = logging.getLogger(__name__)

VALID_STATUSES = {"open", "in_progress", "closed"}
VALID_PRIORITIES = {"low", "medium", "high", "urgent"}


def build_ticket_tools(
    db: Session,
    user: User,
    tracker: ActionTracker,
) -> list:
    user_id = user.id

    def _owned_ticket(ticket_id: int) -> SupportTicket | None:
        return (
            db.query(SupportTicket)
            .filter(
                SupportTicket.id == ticket_id,
                SupportTicket.user_id == user_id,
            )
            .first()
        )

    @tool
    def list_my_tickets(status_filter: str | None = None) -> list[dict] | dict:
        """List the logged-in user's support tickets.

        status_filter: optional filter ('open', 'in_progress', or 'closed').
        """
        query = db.query(SupportTicket).filter(SupportTicket.user_id == user_id)

        if status_filter:
            normalized = status_filter.strip().lower()
            if normalized not in VALID_STATUSES:
                return {
                    "error": "status_filter must be one of: open, in_progress, closed."
                }
            query = query.filter(SupportTicket.status == normalized)

        rows = query.order_by(SupportTicket.created_at.desc()).all()
        return [
            {
                "ticket_id": row.id,
                "subject": row.subject,
                "description": row.description,
                "status": row.status,
                "priority": row.priority,
                "created_at": row.created_at.isoformat() if row.created_at else None,
            }
            for row in rows
        ]

    @tool
    def create_support_ticket(
        subject: str,
        description: str,
        priority: str = "medium",
        confirmed: bool = False,
    ) -> dict:
        """Create a new support ticket for the logged-in user.

        subject: short summary of the issue (1-200 chars).
        description: detailed problem description.
        priority: 'low', 'medium', 'high', or 'urgent' (default 'medium').
        confirmed: leave false first to show a summary; set true only after
        the user explicitly confirms in their next message.
        """
        clean_subject = (subject or "").strip()
        clean_description = (description or "").strip()
        clean_priority = (priority or "medium").strip().lower()

        if not clean_subject or len(clean_subject) > 200:
            return {"error": "Subject must be between 1 and 200 characters."}
        if not clean_description:
            return {"error": "Description cannot be empty."}
        if clean_priority not in VALID_PRIORITIES:
            return {
                "error": "Priority must be one of: low, medium, high, urgent."
            }

        action = {
            "type": "create_ticket",
            "subject": clean_subject,
            "description": clean_description,
            "priority": clean_priority,
        }

        if not tracker.is_confirmed(action, confirmed):
            tracker.propose(action)
            return {
                "status": "needs_confirmation",
                "summary": {
                    "customer_name": user.full_name,
                    "customer_email": user.email,
                    "subject": clean_subject,
                    "description": clean_description,
                    "priority": clean_priority,
                },
                "instruction": CONFIRM_INSTRUCTION,
            }

        ticket = SupportTicket(
            user_id=user_id,
            customer_name=user.full_name,
            customer_email=user.email,
            subject=clean_subject,
            description=clean_description,
            priority=clean_priority,
        )
        db.add(ticket)
        db.commit()
        db.refresh(ticket)

        tracker.finish()
        return {
            "status": "created",
            "ticket_id": ticket.id,
            "subject": ticket.subject,
            "priority": ticket.priority,
            "ticket_status": ticket.status,
        }

    @tool
    def update_my_ticket(
        ticket_id: int,
        status: str | None = None,
        priority: str | None = None,
        confirmed: bool = False,
    ) -> dict:
        """Update the status or priority of one of the user's support tickets.

        ticket_id: id from list_my_tickets.
        status: optional new status ('open', 'in_progress', or 'closed').
        priority: optional new priority ('low', 'medium', 'high', or 'urgent').
        confirmed: leave false first to confirm; set true after user agrees.
        """
        ticket = _owned_ticket(ticket_id)
        if ticket is None:
            return {"error": "Support ticket not found."}

        clean_status = status.strip().lower() if status else None
        clean_priority = priority.strip().lower() if priority else None

        if clean_status is None and clean_priority is None:
            return {"error": "Provide a new status or priority to update."}
        if clean_status is not None and clean_status not in VALID_STATUSES:
            return {
                "error": "Status must be one of: open, in_progress, closed."
            }
        if clean_priority is not None and clean_priority not in VALID_PRIORITIES:
            return {
                "error": "Priority must be one of: low, medium, high, urgent."
            }

        action = {
            "type": "update_ticket",
            "ticket_id": ticket.id,
            "status": clean_status,
            "priority": clean_priority,
        }

        if not tracker.is_confirmed(action, confirmed):
            tracker.propose(action)
            return {
                "status": "needs_confirmation",
                "summary": {
                    "ticket_id": ticket.id,
                    "subject": ticket.subject,
                    "current_status": ticket.status,
                    "new_status": clean_status or ticket.status,
                    "current_priority": ticket.priority,
                    "new_priority": clean_priority or ticket.priority,
                },
                "instruction": CONFIRM_INSTRUCTION,
            }

        if clean_status is not None:
            ticket.status = clean_status
        if clean_priority is not None:
            ticket.priority = clean_priority

        db.commit()
        db.refresh(ticket)

        tracker.finish()
        return {
            "status": "updated",
            "ticket_id": ticket.id,
            "subject": ticket.subject,
            "ticket_status": ticket.status,
            "priority": ticket.priority,
        }

    @tool
    def delete_my_ticket(
        ticket_id: int,
        confirmed: bool = False,
    ) -> dict:
        """Delete one of the logged-in user's support tickets.

        ticket_id: id from list_my_tickets.
        confirmed: leave false first to confirm; set true after user agrees.
        """
        ticket = _owned_ticket(ticket_id)
        if ticket is None:
            return {"error": "Support ticket not found."}

        action = {"type": "delete_ticket", "ticket_id": ticket.id}

        if not tracker.is_confirmed(action, confirmed):
            tracker.propose(action)
            return {
                "status": "needs_confirmation",
                "summary": {
                    "ticket_id": ticket.id,
                    "subject": ticket.subject,
                    "ticket_status": ticket.status,
                    "priority": ticket.priority,
                },
                "instruction": CONFIRM_INSTRUCTION,
            }

        db.delete(ticket)
        db.commit()

        tracker.finish()
        return {
            "status": "deleted",
            "ticket_id": ticket_id,
        }

    @tool
    def not_ticket_related() -> dict:
        """Call this when the user's latest message is NOT about support
        tickets (for example an appointment request or a policy/FAQ question).
        The request is then passed to the appropriate assistant."""
        tracker.handoff = True
        return {"status": "handed_back"}

    return [
        list_my_tickets,
        create_support_ticket,
        update_my_ticket,
        delete_my_ticket,
        not_ticket_related,
    ]
