# Bookworm: Playwright `install-deps` matches available apt packages (trixie/sid often breaks first).
# Python 3.12+: optional `tradingagents` (see requirements-market.txt) requires >=3.12.
FROM python:3.12-slim-bookworm

WORKDIR /app

# curl: API healthcheck; procps: worker pgrep healthcheck; wget: optional probes.
RUN apt-get update && apt-get install -y --no-install-recommends curl procps wget ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt requirements-market.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
    && pip install --no-cache-dir -r requirements-market.txt \
    && python -m playwright install-deps chromium \
    && python -m playwright install chromium

COPY . .
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
