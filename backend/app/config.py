"""Application configuration loaded cleanly via Pydantic Settings."""

from pathlib import Path
from typing import Tuple
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    gemini_api_key: str = ""
    openrouter_api_key: str = ""
    openrouter_model: str = "meta-llama/llama-3.3-70b-instruct:free"
    pinecone_api_key: str = ""
    pinecone_index_host: str = ""
    pinecone_namespace: str = "motorag-reviews"

    firebase_config_path: str = str(Path(__file__).resolve().parents[2] / "firebase-applet-config.json")
    admin_email: str = "vaibhavspofficial@gmail.com"
    daily_discovery_hour_utc: int = 2

    data_dir: str = str(Path(__file__).resolve().parents[2] / "data")
    chunks_path: str = str(Path(__file__).resolve().parents[2] / "chunks.jsonl")
    specs_csv_path: str = str(Path(__file__).resolve().parents[2] / "data" / "processed" / "ice_motorcycles.csv")
    dist_dir: str = str(Path(__file__).resolve().parents[2] / "dist")

    allowed_oem_domains: Tuple[str, ...] = (
        "yamaha-motor-india.com",
        "tvsmotor.com",
        "royalenfield.com",
        "aprilia.com",
        "apriliaindia.com",
        "ktmindia.com",
        "honda2wheelersindia.com",
        "suzukimotorcycle.co.in",
        "bajajauto.com",
        "heromotocorp.com",
        "triumphmotorcycles.in",
        "kawasaki-india.com",
        "bmw-motorrad.in",
        "ducati.com",
        "triumphmotorcycles.co.uk",
        "jawamotorcycles.com",
        "yezdi.com",
        "autocarindia.com",
        "zigwheels.com",
        "bikewale.com",
    )


settings = Settings()
