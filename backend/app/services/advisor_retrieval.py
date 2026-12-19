"""PostgreSQL full-text RAG over live records and private user statements."""
import calendar
import re
from datetime import date, datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import delete, func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import raiseload

from app.core.config import settings
from app.models import AdvisorTurn, Budget, CashflowProfile, Category, Expense, Income, RecurringRule
from app.schemas.ai import AIChatMessage, AIChatResponse, RetrievalSource

STOP_WORDS = set("a an and are am as at be by can could did do does for from had has have how i in is it me my of on or please tell that the this to was were what when which who with would you your remember about much spent spend spending month last today".split())


def search_terms(question: str) -> list[str]:
    terms = list(dict.fromkeys(
        token for token in re.findall(r"[^\W_]+", question.casefold(), re.UNICODE)
        if len(token) > 1 and token not in STOP_WORDS
    ))[:16]
    if any(term in terms for term in ("goal", "goals", "saving", "savings", "save")):
        terms = list(dict.fromkeys(terms + ["goal", "saving", "savings", "save"]))[:16]
    return terms


def requested_period(question: str, today: date) -> tuple[date, date]:
    """Resolve explicit month references, defaulting to the current month."""
    start = today.replace(day=1)
    if re.search(r"\blast month\b", question, re.I):
        start = (start - timedelta(days=1)).replace(day=1)
    explicit = re.search(r"\b(20\d{2})-(0[1-9]|1[0-2])(?:-\d{2})?\b", question)
    if explicit:
        start = date(int(explicit[1]), int(explicit[2]), 1)
    else:
        for number, name in enumerate(calendar.month_name):
            if name and re.search(rf"\b{name}\b", question, re.I):
                year = re.search(r"\b20\d{2}\b", question)
                start = date(int(year[0]) if year else today.year - int(number > today.month), number, 1)
                break
    end = (start.replace(day=28) + timedelta(days=4)).replace(day=1)
    return start, end


def normalize_citations(reply: str, sources: list[RetrievalSource]) -> str:
    references = {source.id: str(index) for index, source in enumerate(sources, 1)}

    def replace(match):
        value = match[1]
        if value in references:
            return f"[{references[value]}]"
        if value.isdigit() and 1 <= int(value) <= len(sources):
            return f"[{int(value)}]"
        return ""

    return re.sub(r"\[(\d+|(?:expense|income|budget|balance|recurring|memory|expense-total|income-total):[^\]\n]+)\]", replace, reply)


def text_query(text, terms):
    vector = func.to_tsvector(literal_column("'simple'"), text)
    query = func.websearch_to_tsquery(literal_column("'simple'"), " OR ".join(terms))
    return vector.op("@@")(query), func.ts_rank_cd(vector, query)


class AdvisorRetrieval:
    @staticmethod
    async def history(session: AsyncSession, user_id: UUID, limit: int = 20):
        cutoff = datetime.now(timezone.utc) - timedelta(days=settings.CHAT_MEMORY_RETENTION_DAYS)
        rows = (await session.scalars(select(AdvisorTurn).where(
            AdvisorTurn.user_id == user_id, AdvisorTurn.created_at >= cutoff,
        ).order_by(AdvisorTurn.created_at.desc(), AdvisorTurn.id.desc()).limit(limit))).all()
        return list(reversed(rows))

    @staticmethod
    async def remember(session: AsyncSession, user_id: UUID, question: str, response: AIChatResponse):
        session.add(AdvisorTurn(user_id=user_id, question=question, response=response.model_dump(mode="json")))
        await session.flush()
        retained = select(AdvisorTurn.id).where(AdvisorTurn.user_id == user_id).order_by(
            AdvisorTurn.created_at.desc(), AdvisorTurn.id.desc()
        ).limit(settings.CHAT_MEMORY_MAX_TURNS)
        cutoff = datetime.now(timezone.utc) - timedelta(days=settings.CHAT_MEMORY_RETENTION_DAYS)
        await session.execute(delete(AdvisorTurn).where(
            AdvisorTurn.user_id == user_id,
            (AdvisorTurn.created_at < cutoff) | AdvisorTurn.id.not_in(retained),
        ))

    @staticmethod
    async def recall(session: AsyncSession, user_id: UUID, question: str):
        """RAG phase: recall conversational context before loading financial state."""
        recent = await AdvisorRetrieval.history(session, user_id, limit=3)
        terms = search_terms(question)
        # Resolve short follow-up questions using the last persisted user statement.
        if len(terms) < 2 and recent:
            terms = search_terms(question + " " + recent[-1].question)
        memories = []
        if terms:
            match, rank = text_query(AdvisorTurn.question, terms)
            cutoff = datetime.now(timezone.utc) - timedelta(days=settings.CHAT_MEMORY_RETENTION_DAYS)
            rows = (await session.scalars(select(AdvisorTurn).where(
                AdvisorTurn.user_id == user_id, AdvisorTurn.created_at >= cutoff, match,
            ).order_by(rank.desc(), AdvisorTurn.created_at.desc()).limit(3))).all()
            for turn in rows:
                memories.append(RetrievalSource(id=f"memory:{turn.id}", kind="memory", title="Earlier user statement",
                    excerpt=f"{turn.created_at.isoformat()}: {turn.question[:600]}. User-supplied statement; verify financial facts against current records."))
        history = []
        for turn in recent:
            history.extend([AIChatMessage(role="user", content=turn.question),
                AIChatMessage(role="assistant", content=turn.response.get("reply", "")[:2000])])
        return memories, history, terms

    @staticmethod
    async def retrieve(session: AsyncSession, user_id: UUID, question: str, recalled=None):
        memories, history, terms = recalled if recalled is not None else await AdvisorRetrieval.recall(session, user_id, question)
        sources = list(memories)
        start, end = requested_period(question, date.today())

        async def transactions(model, date_column, kind):
            text = func.concat(model.title, " ", func.coalesce(model.notes, ""))
            if model is Expense:
                text = func.concat(text, " ", Category.name)
            match, rank = text_query(text, terms)
            stmt = select(model).options(raiseload("*"))
            if model is Expense:
                stmt = stmt.join(Category, model.category_id == Category.id).where(Category.user_id == user_id)
            stmt = stmt.where(model.user_id == user_id)
            if terms:
                stmt = stmt.where(match).order_by(rank.desc())
            else:
                stmt = stmt.where(date_column >= start, date_column < end)
            rows = (await session.scalars(stmt.order_by(date_column.desc(), model.id).limit(3))).all()
            for row in rows:
                sources.append(RetrievalSource(
                    id=f"{kind}:{row.id}", kind=kind, title=row.title,
                    excerpt=f"{getattr(row, date_column.key)} | INR {row.amount} | {row.title} | {(row.notes or '')[:300]}",
                    facts={"amount": str(row.amount), "date": str(getattr(row, date_column.key))},
                ))
            total_stmt = select(func.coalesce(func.sum(model.amount), 0), func.count(model.id)).where(
                model.user_id == user_id, date_column >= start, date_column < end,
            )
            total, count = (await session.execute(total_stmt)).one()
            sources.append(RetrievalSource(
                id=f"{kind}-total:{start}", kind="aggregate", title=f"{kind.title()} total for {start:%B %Y}",
                excerpt=f"Exact total INR {total} from {count} records. Period {start} inclusive to {end} exclusive. Individual retrieved records may be from other dates and are not an exhaustive list.",
                facts={"total": str(total), "count": count, "period_start": str(start), "period_end_exclusive": str(end)},
            ))

        await transactions(Expense, Expense.expense_date, "expense")
        await transactions(Income, Income.income_date, "income")
        profile = await session.scalar(select(CashflowProfile).options(raiseload("*")).where(CashflowProfile.user_id == user_id))
        if profile:
            sources.append(RetrievalSource(id=f"balance:{profile.id}", kind="balance", title="Recorded cash balance",
                excerpt=f"INR {profile.current_balance}; chosen safety buffer INR {profile.low_balance_threshold}; last updated {profile.updated_at.isoformat()}",
                facts={"current_balance": str(profile.current_balance), "cash_buffer": str(profile.low_balance_threshold), "updated_at": profile.updated_at.isoformat()}))
        budgets = (await session.execute(select(Budget, Category.name).options(raiseload("*")).outerjoin(
            Category, (Budget.category_id == Category.id) & (Category.user_id == user_id)
        ).where(Budget.user_id == user_id, Budget.period_month == start).order_by(Budget.limit_amount.desc()).limit(3))).all()
        for budget, name in budgets:
            sources.append(RetrievalSource(id=f"budget:{budget.id}", kind="budget", title=f"{name or 'Overall'} budget",
                excerpt=f"{start:%B %Y} limit INR {budget.limit_amount}. Overall and category limits must not be added together.",
                facts={"limit": str(budget.limit_amount), "period": str(start), "category": name, "scope": "category" if budget.category_id else "overall"}))
        rules = (await session.scalars(select(RecurringRule).options(raiseload("*")).where(
            RecurringRule.user_id == user_id, RecurringRule.is_active.is_(True)
        ).order_by(RecurringRule.due_day, RecurringRule.id).limit(3))).all()
        for rule in rules:
            sources.append(RetrievalSource(id=f"recurring:{rule.id}", kind="recurring", title=rule.title,
                excerpt=f"Scheduled {rule.rule_type}, INR {rule.amount}, {rule.frequency}, due day {rule.due_day}. An expected event, not confirmation of payment.",
                facts={"amount": str(rule.amount), "rule_type": rule.rule_type, "frequency": rule.frequency, "due_day": rule.due_day}))
        # Apply one shared context budget and return exactly the sources sent to the model.
        bounded = []
        remaining = settings.RAG_CONTEXT_CHARS
        def relevance(source):
            if source.kind == "memory":
                return (1, 0)
            if source.kind in ("aggregate", "balance"):
                return (2, 0)
            text = (source.title + " " + source.excerpt).casefold()
            return (0, sum(term in text for term in terms))

        sources.sort(key=relevance, reverse=True)
        for source in sources[:settings.RAG_MAX_SOURCES]:
            cost = len(source.model_dump_json())
            if cost <= remaining:
                bounded.append(source)
                remaining -= cost
        return bounded, history
