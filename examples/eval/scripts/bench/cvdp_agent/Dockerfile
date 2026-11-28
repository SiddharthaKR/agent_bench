FROM nvidia/cvdp-sim:v1.0.0

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates gnupg \
	&& curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
	&& apt-get install -y --no-install-recommends nodejs \
	&& apt-get clean && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY config.json tsconfig.json ./
COPY src ./src
COPY agents/fpga ./agents/fpga
COPY scripts/bench/cvdp_agent/run.mjs ./scripts/bench/cvdp_agent/run.mjs

RUN mkdir -p /code && chmod 777 /code

ENTRYPOINT ["node", "/app/scripts/bench/cvdp_agent/run.mjs"]
