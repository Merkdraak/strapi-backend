FROM node:20-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/app

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

COPY . .
ENV NODE_ENV=production
# Koekje has 4GB RAM. Cap the admin compile so Node is not SIGKILLed inside the buildkit cgroup.
RUN NODE_OPTIONS=--max-old-space-size=2048 npm run build

EXPOSE 1337
CMD ["npm", "run", "start"]
