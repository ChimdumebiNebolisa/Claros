"""Keep offline regression tests independent of developer provider settings."""

import os

from backend.config import Settings

Settings.model_config["env_file"] = None
for key in (
    "CLAROS_OPENAI_API_KEY",
    "CLAROS_SEMANTIC_ENGINE",
    "CLAROS_REALTIME_ENGINE",
    "CLAROS_PDF_ENGINE",
    "CLAROS_STORAGE_BACKEND",
    "CLAROS_ENVIRONMENT",
):
    os.environ.pop(key, None)
