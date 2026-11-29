# Build stage
FROM node:20-alpine as build

# Accept build arguments
ARG REACT_APP_API_URL
ARG REACT_APP_FHIR_ENDPOINT

WORKDIR /app

# Copy package files
COPY package*.json ./

# Modules composed into this deployment (scripts/sync-modules.py) declare
# their packages in src/modules/<key>/package.json; npm installs them through
# the src/modules/* workspace, so the module directories must be present
# before the install. package-lock.modules.json, when the deployment has one,
# is that composition's pinned resolution (docs/MODULES.md).
COPY src/modules ./src/modules
RUN if [ -f package-lock.modules.json ]; then cp package-lock.modules.json package-lock.json; fi

# Install dependencies (use npm install instead of npm ci to avoid lock file issues)
# Using --legacy-peer-deps to handle dependency conflicts
RUN npm install --legacy-peer-deps

# Copy source code
COPY . .

# Set environment variables for build
ENV REACT_APP_API_URL=${REACT_APP_API_URL}
ENV REACT_APP_FHIR_ENDPOINT=${REACT_APP_FHIR_ENDPOINT}
ENV NODE_ENV=production

# Build the application with production URLs baked in
# CI=false prevents treating warnings as errors during build
RUN CI=false npm run build

# Production stage
FROM nginx:alpine

# Copy custom nginx config (non-SSL for internal frontend)
COPY nginx-default.conf /etc/nginx/conf.d/default.conf

# Copy built application from build stage
COPY --from=build /app/build /usr/share/nginx/html

# Ensure proper permissions on all files
RUN chmod -R 644 /usr/share/nginx/html/* && \
    find /usr/share/nginx/html -type d -exec chmod 755 {} \;

# Expose port
EXPOSE 80

# Health check
# 127.0.0.1 explicitly: alpine resolves `localhost` to ::1 first, but nginx
# here binds IPv4 only — the old probe failed and the container sat
# "unhealthy" forever while serving fine. /health is the nginx stub route.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://127.0.0.1/health || exit 1

# Start nginx
CMD ["nginx", "-g", "daemon off;"]