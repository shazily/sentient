from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Optional
from uuid import uuid4

from sqlmodel import Field, SQLModel


class ConnectorType(str, Enum):
    """Canonical ``connector.connector_type`` values (stored as plain strings in DB)."""

    RSS = "rss"
    REST_API = "rest_api"
    OPEN_DATA = "open_data"
    SCRAPER = "scraper"
    UPLOAD = "upload"
    MARKET_ANALYSIS = "market_analysis"


def now_utc() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def uuid4_str() -> str:
    return str(uuid4())


class User(SQLModel, table=True):
    """End-user account (optional; used when USER_AUTH_ENABLED=1)."""

    id: str = Field(default_factory=uuid4_str, primary_key=True)
    email: str = Field(index=True, unique=True)
    username: Optional[str] = Field(default=None, index=True)
    first_name: str = ""
    last_name: str = ""
    organization: str = ""
    password_hash: str
    is_admin: bool = False
    is_active: bool = Field(default=True)
    subscription_tier: str = "free"  # free | premium
    premium_expires_at: Optional[datetime] = None
    # When set and tier is paid, chat uses this model on the active provider instead of the instance default.
    preferred_chat_model: Optional[str] = None
    created_at: datetime = Field(default_factory=now_utc)


class AccessRequest(SQLModel, table=True):
    """Visitor asked for an account while registration is invite-only."""

    __tablename__ = "access_request"

    id: str = Field(default_factory=uuid4_str, primary_key=True)
    email: str = Field(index=True)
    display_name: str = ""
    message: str = ""
    first_name: str = ""
    last_name: str = ""
    organization: str = ""
    hear_about_us: str = ""
    use_case: str = ""
    status: str = "pending"  # pending | rejected | invited
    created_at: datetime = Field(default_factory=now_utc)


class PremiumSignupLead(SQLModel, table=True):
    """Public premium interest form; mirrors Google Form fields for operator review."""

    __tablename__ = "premium_signup_lead"

    id: str = Field(default_factory=uuid4_str, primary_key=True)
    email: str = Field(index=True)
    first_name: str = ""
    last_name: str = ""
    organization: str = ""
    hear_about_us: str = ""
    use_case: str = ""
    untitled_response: str = ""
    client_ip: Optional[str] = None
    user_agent: Optional[str] = None
    google_forward_status: str = "pending"
    google_forward_detail: str = ""
    created_at: datetime = Field(default_factory=now_utc)


class SignupInvite(SQLModel, table=True):
    """Single-use link to complete signup (password) for a given email."""

    __tablename__ = "signup_invite"

    id: str = Field(default_factory=uuid4_str, primary_key=True)
    email: str = Field(index=True)
    token_hash: str = Field(index=True, unique=True)
    expires_at: datetime
    used_at: Optional[datetime] = None
    access_request_id: Optional[str] = Field(default=None, foreign_key="access_request.id", index=True)
    created_at: datetime = Field(default_factory=now_utc)


class LLMProviderConfig(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    name: str
    provider_type: str
    base_url: Optional[str] = None
    api_key_encrypted: Optional[str] = None
    last_model_sync_at: Optional[datetime] = None
    active_model: Optional[str] = None
    is_active: bool = False
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)


class Connector(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    name: str
    connector_type: str
    endpoint: str
    auth_type: str = "none"
    auth_config_encrypted: Optional[str] = None
    poll_interval_minutes: int = 60
    retention_days: int = 30
    scraper_config: str = "{}"
    output_mapping: str = "{}"
    enabled: bool = True
    last_polled_at: Optional[datetime] = None
    last_poll_status: Optional[str] = None
    last_poll_message: Optional[str] = None
    created_at: datetime = Field(default_factory=now_utc)
    owner_user_id: Optional[str] = Field(default=None, index=True)


class Keyword(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    connector_id: str = Field(foreign_key="connector.id", ondelete="CASCADE")
    term: str
    created_at: datetime = Field(default_factory=now_utc)


class AnalysisFramework(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    name: str
    description: str = ""
    system_prompt: str
    is_active: bool = False
    is_builtin: bool = False
    created_at: datetime = Field(default_factory=now_utc)


class Signal(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    connector_id: str = Field(foreign_key="connector.id", ondelete="CASCADE", index=True)
    title: str
    body: str = ""
    url: Optional[str] = None
    author: Optional[str] = None
    published_at: Optional[datetime] = None
    fetched_at: datetime = Field(default_factory=now_utc)
    matched_keywords: str = "[]"
    classification_code: Optional[str] = None
    classification_label: Optional[str] = None
    classification_framework: str = "general"
    confidence: Optional[str] = None
    reasoning: Optional[str] = None
    classified: bool = False
    classified_at: Optional[datetime] = None
    classified_by_model: Optional[str] = None
    fingerprint: str = Field(index=True)
    qdrant_synced: bool = False
    token_usage: int = 0
    latency_ms: int = 0
    # JSON string: e.g. {"price_series":[{"date":"...","close":123.4},...]} for market_analysis UI.
    analysis_metadata: str = Field(default="{}")


class ChatSession(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    title: str = "New session"
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)
    owner_user_id: Optional[str] = Field(default=None, foreign_key="user.id", index=True)
    anon_scope: Optional[str] = Field(default=None, index=True)


class ChatMessage(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    session_id: str = Field(foreign_key="chatsession.id", ondelete="CASCADE")
    role: str
    content: str
    signal_ids_used: str = "[]"
    connector_ids_used: str = "[]"
    model_used: Optional[str] = None
    token_usage: int = 0
    latency_ms: int = 0
    created_at: datetime = Field(default_factory=now_utc)


class AuditEvent(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    entity_type: str
    entity_id: Optional[str] = None
    action: str
    message: str
    metadata_json: str = "{}"
    created_at: datetime = Field(default_factory=now_utc, index=True)


class BlogPost(SQLModel, table=True):
    """Public blog articles; body is Markdown (rendered in the web app)."""

    __tablename__ = "blog_post"

    id: str = Field(default_factory=uuid4_str, primary_key=True)
    slug: str = Field(index=True, unique=True, max_length=160)
    title: str = Field(max_length=300)
    excerpt: str = Field(default="", max_length=2000)
    body_md: str = ""
    published: bool = False
    published_at: Optional[datetime] = None
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)


class BlogComment(SQLModel, table=True):
    __tablename__ = "blog_comment"

    id: str = Field(default_factory=uuid4_str, primary_key=True)
    post_id: str = Field(foreign_key="blog_post.id", ondelete="CASCADE", index=True)
    author_display: str = Field(default="", max_length=120)
    body: str = Field(default="", max_length=4000)
    created_at: datetime = Field(default_factory=now_utc)


class ConnectorRun(SQLModel, table=True):
    id: str = Field(default_factory=uuid4_str, primary_key=True)
    connector_id: str = Field(foreign_key="connector.id", ondelete="CASCADE", index=True)
    run_type: str = "manual_poll"  # manual_poll | test
    status: str = "ok"  # ok | error | partial
    ingested: int = 0
    skipped_duplicate: int = 0
    skipped_no_match: int = 0
    error_count: int = 0
    message: str = ""
    started_at: datetime = Field(default_factory=now_utc)
    finished_at: datetime = Field(default_factory=now_utc)
