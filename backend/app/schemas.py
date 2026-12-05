"""Pydantic v2 request and response contracts compatible with the React SPA."""

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class MotorcycleSpecs(BaseModel):
    brand: str
    model: str
    variant: Optional[str] = None
    body_type: Optional[str] = None
    fuel_type: Optional[str] = None
    segment_group: Optional[str] = None
    ex_showroom_price_inr: Optional[float] = None
    engine_cc: Optional[float] = None
    power_bhp: Optional[float] = None
    torque_nm: Optional[float] = None
    mileage_kmpl: Optional[float] = None
    top_speed_kmph: Optional[float] = None
    transmission: Optional[str] = None
    kerb_weight_kg: Optional[float] = None
    seat_height_mm: Optional[float] = None
    ground_clearance_mm: Optional[float] = None
    fuel_tank_l: Optional[str] = None
    abs_channels: Optional[str] = None
    digital_cluster_yn: Optional[str] = None
    bluetooth_yn: Optional[str] = None
    keyless_start_yn: Optional[str] = None
    usb_charging_yn: Optional[str] = None
    led_lighting_yn: Optional[str] = None
    warranty: Optional[str] = None


class Source(BaseModel):
    chunk_id: str
    motorcycle_id: Optional[str] = None
    brand: Optional[str] = None
    model: Optional[str] = None
    variant: Optional[str] = None
    youtube_url: Optional[str] = None
    image_url: Optional[str] = None
    snippet: str
    specs: Optional[MotorcycleSpecs] = None


class MotorcycleVariant(BaseModel):
    variant_id: str
    motorcycle_id: Optional[str] = None
    brand: str
    model: str
    variant_name: str
    ex_showroom_price_inr: Optional[float] = None
    price_delta_inr: Optional[float] = None
    is_base: bool = False
    is_reviewed_variant: bool = False
    abs_channels: Optional[str] = None
    braking_front: Optional[str] = None
    braking_rear: Optional[str] = None
    wheel_type: Optional[str] = None
    instrument_cluster: Optional[str] = None
    key_features: List[str] = Field(default_factory=list)
    diff_from_base: List[str] = Field(default_factory=list)
    colors: List[str] = Field(default_factory=list)
    oem_url: Optional[str] = None
    source_type: str = "gemini_search"
    verified_at: Optional[str] = None


class VariantResearchRequest(BaseModel):
    motorcycle_id: Optional[str] = None
    brand: Optional[str] = None
    model: Optional[str] = None
    force_refresh: bool = False


class VariantResearchResponse(BaseModel):
    motorcycle_id: Optional[str] = None
    brand: str
    model: str
    reviewed_variant: Optional[str] = None
    variants: List[MotorcycleVariant] = Field(default_factory=list)
    variant_summary: str
    source_type: str
    cached: bool = False
    verified_at: str


class BatchVariantResearchRequest(BaseModel):
    limit: int = Field(default=6, ge=1, le=20)
    force_refresh: bool = False


class BatchVariantResearchResponse(BaseModel):
    run_id: str
    researched_count: int
    total_variants_found: int
    results: List[VariantResearchResponse] = Field(default_factory=list)


class MotorcycleBrief(BaseModel):
    motorcycle_id: str
    brand: Optional[str] = None
    model: Optional[str] = None
    variant: Optional[str] = None
    body_type: Optional[str] = None
    ex_showroom_price_inr: Optional[float] = None
    engine_cc: Optional[float] = None
    power_bhp: Optional[float] = None
    mileage_kmpl: Optional[float] = None
    youtube_url: Optional[str] = None
    image_url: Optional[str] = None
    official_source_url: Optional[str] = None
    last_verified_at: Optional[str] = None
    specs: Optional[MotorcycleSpecs] = None
    variants: List[MotorcycleVariant] = Field(default_factory=list)
    variant_count: Optional[int] = None


class EmbeddingSimilarityRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=1500)
    compare_to: Optional[List[str]] = None
    brand: Optional[str] = None
    body_type: Optional[str] = None
    top_k: int = Field(default=8, ge=1, le=30)


class AskRequest(BaseModel):
    question: str = Field(..., min_length=2, max_length=1500)
    brand: Optional[str] = None
    motorcycle_id: Optional[str] = None
    body_type: Optional[str] = None
    top_k: int = Field(default=6, ge=1, le=15)
    rerank: bool = True


class AskResponse(BaseModel):
    answer: str
    sources: List[Source]
    applied_criteria: List[str] = Field(default_factory=list)
    cache_hit: bool = False
    retrieval_backend: str = "hybrid-rrf"
    reranker_used: Optional[str] = None
    semantic_embeddings_active: bool = False


class ConversationTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., max_length=4000)


class RecommendRequest(BaseModel):
    question: str = Field(..., min_length=2, max_length=1500)
    history: List[ConversationTurn] = Field(default_factory=list, max_length=12)
    active_motorcycle_ids: List[str] = Field(default_factory=list, max_length=12)
    top_k: int = Field(default=6, ge=1, le=12)
    rerank: bool = True


class RecommendResponse(AskResponse):
    tools_invoked: List[str] = Field(default_factory=list)
    suggested_followups: List[str] = Field(default_factory=list)


class SemanticIndexRequest(BaseModel):
    batch_limit: int = Field(default=500, ge=10, le=5000)
    force_reembed: bool = False
    sync_pinecone: bool = True


class SemanticIndexResponse(BaseModel):
    status: str
    model: str
    dimension: int
    newly_embedded: int
    total_semantic_embeddings: int
    total_chunks: int
    pinecone_synced: int = 0
    features_indexed: int = 0
    message: str


class LaunchDiscoveryItem(BaseModel):
    discovery_id: str
    brand: str
    model: str
    variant: Optional[str] = "Standard"
    body_type: str
    ex_showroom_price_inr: float = Field(..., gt=0)
    engine_cc: float = Field(..., gt=0)
    power_bhp: float = Field(..., gt=0)
    torque_nm: Optional[float] = None
    mileage_kmpl: Optional[float] = None
    seat_height_mm: Optional[float] = None
    abs_channels: str = "Dual Channel"
    oem_url: str
    diff_summary: str
    verification_status: Literal["pending", "applied", "rejected"] = "pending"
    agent_source: Literal["launch_discovery", "price_watchdog"] = "launch_discovery"
    discovered_at: str


class DiscoveryRunResponse(BaseModel):
    run_id: str
    status: str
    discovered_count: int
    items: List[LaunchDiscoveryItem]
    review_chunks_added: int = 0
    benchmark_passed: bool = True
    summary: str


class CompareAnalyzeRequest(BaseModel):
    motorcycle_ids: List[str] = Field(..., min_length=2, max_length=4)


class BikeProsCons(BaseModel):
    motorcycle_id: str
    name: str
    pros: List[str]
    cons: List[str]
    best_for: str


class CompareAnalyzeResponse(BaseModel):
    verdict: str
    winner_id: Optional[str] = None
    items: List[BikeProsCons]


class OnRoadEstimateRequest(BaseModel):
    ex_showroom_price_inr: float = Field(..., gt=0)
    engine_cc: float = Field(default=150, ge=50, le=2500)
    mileage_kmpl: float = Field(default=35, gt=0, le=120)
    state_code: str = Field(default="MH", min_length=2, max_length=4)
    down_payment_inr: float = Field(default=35000, ge=0)
    tenure_months: int = Field(default=36, ge=6, le=84)
    annual_interest_pct: float = Field(default=9.5, ge=0, le=30)
    daily_commute_km: float = Field(default=30, ge=0, le=500)
    fuel_price_inr: float = Field(default=104.0, gt=0, le=300)


class OnRoadEstimateResponse(BaseModel):
    ex_showroom_price_inr: float
    rto_tax_inr: float
    insurance_5yr_inr: float
    handling_fastag_inr: float
    on_road_price_inr: float
    loan_principal_inr: float
    monthly_emi_inr: float
    monthly_fuel_inr: float
    three_year_service_inr: float
    three_year_running_cost_inr: float


class BenchmarkQueryResult(BaseModel):
    query: str
    expected_top_keywords: List[str]
    top_match: str
    top1_pass: bool
    precision_at_5: float
    latency_ms: float


class BenchmarkRunResponse(BaseModel):
    run_id: str
    top1_accuracy: float
    precision_at_5: float
    avg_latency_ms: float
    cache_hit_rate: float
    pinecone_active: bool
    total_queries: int
    details: List[BenchmarkQueryResult]
