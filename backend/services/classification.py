from __future__ import annotations

import json
import re
from datetime import datetime

from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from models import AnalysisFramework, Signal
from services.llm.base import LLMProvider


def _extract_json(text: str) -> dict | None:
    text = text.strip()
    m = re.search(r"\{[\s\S]*\}", text)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return None


async def classify_signal(
    session: AsyncSession,
    provider: LLMProvider,
    model: str,
    signal: Signal,
) -> Signal:
    fw = (
        await session.exec(select(AnalysisFramework).where(AnalysisFramework.is_active == True))
    ).first()
    if not fw:
        fw = (await session.exec(select(AnalysisFramework).where(AnalysisFramework.name == "general"))).first()
    system_prompt = (fw.system_prompt if fw else "Classify the text.") + (
        '\nRespond ONLY with valid JSON: {"code":"...","label":"...","confidence":"high|medium|low","reasoning":"one sentence"}'
    )
    user = f"Title: {signal.title}\nBody: {signal.body[:800]}"
    try:
        raw = await provider.complete(system_prompt, user)
        data = _extract_json(raw) or {}
        code = str(data.get("code") or "UNCLASSIFIED")[:64]
        label = str(data.get("label") or "Unclassified")[:256]
        conf = str(data.get("confidence") or "low").lower()
        if conf not in ("high", "medium", "low"):
            conf = "low"
        reasoning = str(data.get("reasoning") or "")[:2000]
        signal.classification_code = code
        signal.classification_label = label
        signal.confidence = conf
        signal.reasoning = reasoning
        signal.classified = True
        signal.classified_at = datetime.utcnow()
        signal.classified_by_model = model
        signal.classification_framework = fw.name if fw else "general"
    except Exception:
        signal.classification_code = "UNCLASSIFIED"
        signal.classification_label = "Unclassified"
        signal.confidence = "low"
        signal.reasoning = "Classification failed or model error."
        signal.classified = True
        signal.classified_at = datetime.utcnow()
        signal.classified_by_model = model
    session.add(signal)
    await session.commit()
    await session.refresh(signal)
    return signal
