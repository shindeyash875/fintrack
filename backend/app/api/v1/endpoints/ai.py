import logging
from typing import Optional, Set
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import delete, select

from app.api.dependencies import get_current_user, get_db, limiter
from app.models.user import User
from app.models.advisor_turn import AdvisorTurn
from app.schemas.ai import (
    AffordabilityRequest,
    AffordabilityResponse,
    AIChatRequest,
    AIChatResponse,
    AdvisorHistoryTurn,
    ApplySmartBudgetRequest,
    AutoBudgetGenerateRequest,
    MonthlyDigestResponse,
    ParseExpenseRequest,
    ParsedExpenseData,
    ScannedReceiptData,
    SmartBudgetPlanResponse,
    SpendingForecastResponse,
)
from app.schemas.common import ApiResponse
from app.services.ai.base import AIConfigurationError, AIProviderError
from app.services.ai_service import AIService
from app.services.advisor_retrieval import AdvisorRetrieval

logger = logging.getLogger(__name__)

router = APIRouter()

ALLOWED_MIME_TYPES: Set[str] = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/jpg",
    "application/octet-stream",  # Fallback for some mobile camera uploads
}
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB


@router.post(
    "/scan-receipt",
    response_model=ApiResponse[ScannedReceiptData],
    summary="Scan receipt, bill, or UPI payment screenshot using Vision AI",
)
@limiter.limit("15/minute")
async def scan_receipt(
    request: Request,
    file: UploadFile = File(..., description="Receipt, bill, or payment screenshot image"),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Extracts transaction title, total amount (INR), date, payment mode, and category
    from an uploaded image using Vision AI (Google Gemini / OpenAI / Claude).
    """
    content_type = file.content_type or "image/jpeg"
    if content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported image type '{content_type}'. Please upload a JPEG, PNG, or WEBP image.",
        )

    image_bytes = await file.read()
    if not image_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )

    if len(image_bytes) > MAX_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File size exceeds limit of {MAX_FILE_SIZE_BYTES // (1024 * 1024)}MB.",
        )

    try:
        scanned_data = await AIService.scan_receipt(
            session=session,
            user_id=current_user.id,
            image_bytes=image_bytes,
            mime_type=content_type if content_type != "application/octet-stream" else "image/jpeg",
        )
        return ApiResponse(success=True, data=scanned_data)

    except AIConfigurationError as exc:
        logger.warning(f"[AI Config Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )
    except AIProviderError as exc:
        logger.error(f"[AI Provider Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI Vision service could not process image: {exc}",
        )
    except Exception as exc:
        logger.error(f"[AI Scan Error] Unexpected exception: {exc}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to scan receipt image due to an internal error.",
        )


@router.post(
    "/parse-expense",
    response_model=ApiResponse[ParsedExpenseData],
    summary="Parse natural language or voice expense text using AI",
)
@limiter.limit("20/minute")
async def parse_expense(
    request: Request,
    payload: ParseExpenseRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Parses unstructured text (e.g. 'Spent 350 on Uber to office via UPI today')
    into clean structured financial data (amount, category, payment mode, date).
    """
    if not payload.text or not payload.text.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Expense text cannot be empty.",
        )

    try:
        parsed_data = await AIService.parse_natural_language_expense(
            session=session,
            user_id=current_user.id,
            text=payload.text.strip(),
        )
        return ApiResponse(success=True, data=parsed_data)

    except AIConfigurationError as exc:
        logger.warning(f"[AI Config Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )
    except AIProviderError as exc:
        logger.error(f"[AI Provider Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI parsing service error: {exc}",
        )
    except Exception as exc:
        logger.error(f"[AI Parse Error] Unexpected exception: {exc}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to parse expense text due to an internal error.",
        )


@router.post(
    "/chat",
    response_model=ApiResponse[AIChatResponse],
    summary="Interactive AI Financial Advisor Chatbot",
)
@limiter.limit("20/minute")
async def chat_with_advisor(
    request: Request,
    payload: AIChatRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Chats with the FinTrack AI Financial Advisor, grounded in real-time user financial data
    (monthly spending, category breakdowns, budget statuses, and recent transactions).
    """
    if not payload.message or not payload.message.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Message cannot be empty.",
        )

    try:
        # Serialize this account's chat writes and clears so reset cannot leave
        # an in-flight turn resurrecting deleted memory.
        # NO KEY UPDATE still serializes chat and clear, without blocking inserts
        # into other tables whose foreign keys reference this user's ID.
        await session.execute(select(User.id).where(User.id == current_user.id).with_for_update(key_share=True))
        chat_response = await AIService.chat_with_advisor(
            session=session,
            user_id=current_user.id,
            message=payload.message.strip(),
            history=payload.history or [],
        )
        await AdvisorRetrieval.remember(session, current_user.id, payload.message.strip(), chat_response)
        await session.commit()
        return ApiResponse(success=True, data=chat_response)

    except Exception as exc:
        await session.rollback()
        logger.error("[AI Chat Error] %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="The advisor could not load or save your conversation. Please try again.") from None


@router.get("/chat/history", response_model=ApiResponse[list[AdvisorHistoryTurn]])
async def get_chat_history(
    current_user: User = Depends(get_current_user), session: AsyncSession = Depends(get_db),
):
    turns = await AdvisorRetrieval.history(session, current_user.id)
    return ApiResponse(success=True, data=[AdvisorHistoryTurn(
        id=turn.id, question=turn.question, response=AIChatResponse.model_validate(turn.response)
    ) for turn in turns])


@router.delete("/chat/history", response_model=ApiResponse[dict])
async def clear_chat_history(
    current_user: User = Depends(get_current_user), session: AsyncSession = Depends(get_db),
):
    await session.execute(select(User.id).where(User.id == current_user.id).with_for_update(key_share=True))
    await session.execute(delete(AdvisorTurn).where(AdvisorTurn.user_id == current_user.id))
    await session.commit()
    return ApiResponse(success=True, data={"cleared": True})


@router.get(
    "/forecast",
    response_model=ApiResponse[SpendingForecastResponse],
    summary="Predictive Spending Forecast & Anomaly Detection",
)
@limiter.limit("30/minute")
async def get_spending_forecast(
    request: Request,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Generates intelligent month-end spending forecast, anomaly spike alerts,
    daily safe spending allowances, and proactive actionable recommendations.
    """
    try:
        forecast_data = await AIService.get_spending_forecast(
            session=session,
            user_id=current_user.id,
        )
        return ApiResponse(success=True, data=forecast_data)

    except AIConfigurationError as exc:
        logger.warning(f"[AI Config Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )
    except AIProviderError as exc:
        logger.error(f"[AI Provider Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI Forecasting service error: {exc}",
        )
    except Exception as exc:
        logger.error(f"[AI Forecast Error] Unexpected exception: {exc}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate spending forecast due to an internal error.",
        )


@router.get(
    "/monthly-digest",
    response_model=ApiResponse[MonthlyDigestResponse],
    summary="AI Monthly Financial Health Digest & Executive Scorecard",
)
@limiter.limit("20/minute")
async def get_monthly_digest(
    request: Request,
    month: Optional[str] = Query(None, description="Month in YYYY-MM or YYYY-MM-DD format (defaults to current month)"),
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Analyzes full monthly transactions, computes Financial Health Score (0-100) & Grade (A+ to D),
    identifies spending leaks, celebrates savings milestones, and creates an AI action plan for the month ahead.
    """
    try:
        digest_data = await AIService.get_monthly_digest(
            session=session,
            user_id=current_user.id,
            month_str=month,
        )
        return ApiResponse(success=True, data=digest_data)

    except AIConfigurationError as exc:
        logger.warning(f"[AI Config Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )
    except AIProviderError as exc:
        logger.error(f"[AI Provider Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI Digest service error: {exc}",
        )
    except Exception as exc:
        logger.error(f"[Monthly Digest Error] Unexpected exception: {exc}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate monthly digest due to an internal error.",
        )


@router.post(
    "/simulate-affordability",
    response_model=ApiResponse[AffordabilityResponse],
    summary="AI Purchase Affordability Simulator ('Can I Afford This?')",
)
@limiter.limit("20/minute")
async def simulate_affordability(
    request: Request,
    payload: AffordabilityRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Simulates purchase impact against user's current month budget, category headroom,
    safe daily spending limit, and provides actionable verdicts and smart alternatives.
    """
    try:
        affordability_data = await AIService.simulate_affordability(
            session=session,
            user_id=current_user.id,
            payload=payload,
        )
        return ApiResponse(success=True, data=affordability_data)

    except AIConfigurationError as exc:
        logger.warning(f"[AI Config Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )
    except AIProviderError as exc:
        logger.error(f"[AI Provider Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI Affordability service error: {exc}",
        )
    except Exception as exc:
        logger.error(f"[Affordability Error] Unexpected exception: {exc}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to simulate affordability due to an internal error.",
        )


@router.post(
    "/generate-smart-budget",
    response_model=ApiResponse[SmartBudgetPlanResponse],
    summary="AI 50/30/20 Smart Auto-Budget & Savings Goal Planner",
)
@limiter.limit("20/minute")
async def generate_smart_budget(
    request: Request,
    payload: AutoBudgetGenerateRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Generates tailored 50/30/20 category budget ceilings and savings milestones
    based on historical spending run rates and lifestyle goals.
    """
    try:
        plan_data = await AIService.generate_smart_budget(
            session=session,
            user_id=current_user.id,
            payload=payload,
        )
        return ApiResponse(success=True, data=plan_data)

    except AIConfigurationError as exc:
        logger.warning(f"[AI Config Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        )
    except AIProviderError as exc:
        logger.error(f"[AI Provider Error] {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"AI Smart Budget service error: {exc}",
        )
    except Exception as exc:
        logger.error(f"[Smart Budget Error] Unexpected exception: {exc}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate smart budget due to an internal error.",
        )


@router.post(
    "/apply-smart-budget",
    response_model=ApiResponse[dict],
    summary="Apply and Persist AI-Generated Smart Budget Limits",
)
@limiter.limit("20/minute")
async def apply_smart_budget(
    request: Request,
    payload: ApplySmartBudgetRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Saves and persists generated category and overall budget ceilings in database.
    """
    try:
        result = await AIService.apply_smart_budget(
            session=session,
            user_id=current_user.id,
            payload=payload,
        )
        return ApiResponse(success=True, data=result)

    except Exception as exc:
        logger.error(f"[Apply Smart Budget Error] Unexpected exception: {exc}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to apply smart budget limits.",
        )





