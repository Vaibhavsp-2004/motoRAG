"""Daily automated scheduler checking new Indian motorcycle launches every 24 hours."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from .agents import AgentOrchestrator
from .config import settings

STATE_FILE = Path(__file__).resolve().parents[1] / "scheduler_state.json"


class DailyDiscoveryScheduler:
    def __init__(self, orchestrator: AgentOrchestrator) -> None:
        self.orchestrator = orchestrator
        self.scheduler = AsyncIOScheduler(timezone="UTC")
        self.last_run_at: Optional[str] = None
        self._load_state()

    def _load_state(self) -> None:
        if STATE_FILE.exists():
            try:
                data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
                self.last_run_at = data.get("last_run_at")
            except Exception:
                self.last_run_at = None

    def _save_state(self, ts: str) -> None:
        self.last_run_at = ts
        try:
            STATE_FILE.write_text(json.dumps({"last_run_at": ts}), encoding="utf-8")
        except Exception:
            pass

    async def run_daily_cycle(self) -> None:
        await self.orchestrator.run_launch_discovery(apply_immediately=False)
        await self.orchestrator.run_price_watchdog()
        self._save_state(datetime.now(timezone.utc).isoformat())

    def start(self) -> None:
        # Schedule automatic daily OEM launch + price watchdog scan
        self.scheduler.add_job(
            self.run_daily_cycle,
            trigger="cron",
            hour=settings.daily_discovery_hour_utc,
            minute=0,
            id="daily_launch_discovery",
            replace_existing=True,
        )
        self.scheduler.start()

    def is_due_today(self) -> bool:
        if not self.last_run_at:
            return True
        try:
            last = datetime.fromisoformat(self.last_run_at)
            return datetime.now(timezone.utc) - last >= timedelta(hours=24)
        except Exception:
            return True

    def stop(self) -> None:
        if self.scheduler.running:
            self.scheduler.shutdown(wait=False)
