# ---------- Stage 1: build the SPA ----------
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY . .

# Empty values = same-origin requests through the nginx reverse proxy below.
ARG VITE_API_URL=
ARG VITE_SOCKET_URL=
ENV VITE_API_URL=${VITE_API_URL} \
    VITE_SOCKET_URL=${VITE_SOCKET_URL}

RUN npm run build

# ---------- Stage 2: serve with nginx ----------
FROM nginx:1.27-alpine AS runtime

# Defaults suit Docker Compose; hosting platforms override them with environment variables.
# "\$http_host" is escaped so Docker stores the literal nginx variable, not an empty string.
ENV PORT=80 \
    BACKEND_UPSTREAM=http://backend:5000 \
    BACKEND_HOST_HEADER=\$http_host \
    NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1

RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
