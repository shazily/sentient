# Production image: fresh `npm run build` on every source change (see CACHEBUST in deploy script).
FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Invalidate Docker layer cache when deploy passes a new CACHEBUST (forces COPY + build).
ARG CACHEBUST=1
ARG VITE_APP_VERSION=1.1.0
# Set to "false" in production builds so the Setup link is hidden from the public chrome (owner uses /setup directly).
ARG VITE_SHOW_SETUP_ENTRY=true
ARG VITE_LINKEDIN_URL=
ARG VITE_SITE_CREDIT=
ARG VITE_UTTERANCES_REPO=
ARG VITE_BLOG_AUTHOR_NAME=
ARG VITE_OLLAMA_BASE_URL=
RUN echo "cachebust=${CACHEBUST}"

COPY . .
# Baked into the bundle: semantic app version + optional image cache-bust id (see footer title).
RUN VITE_UI_BUILD="${CACHEBUST}" VITE_APP_VERSION="${VITE_APP_VERSION}" VITE_SHOW_SETUP_ENTRY="${VITE_SHOW_SETUP_ENTRY}" VITE_LINKEDIN_URL="${VITE_LINKEDIN_URL}" VITE_SITE_CREDIT="${VITE_SITE_CREDIT}" VITE_UTTERANCES_REPO="${VITE_UTTERANCES_REPO}" VITE_BLOG_AUTHOR_NAME="${VITE_BLOG_AUTHOR_NAME}" VITE_OLLAMA_BASE_URL="${VITE_OLLAMA_BASE_URL}" npm run build

FROM nginx:1.27-alpine
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
