FROM node:24-alpine

ENV NODE_ENV=production
ENV PORT=4173
ENV DATA_DIR=/app/data
ENV UPLOAD_DIR=/app/uploads

WORKDIR /app

COPY package.json server.mjs storage.mjs seed-profiles.mjs notifications.mjs kyc-providers.mjs ./
COPY index.html admin.html legal.html styles.css app.js manifest.webmanifest sw.js robots.txt ./
COPY assets ./assets

RUN mkdir -p /app/data /app/uploads && chown -R node:node /app

USER node

EXPOSE 4173

VOLUME ["/app/data", "/app/uploads"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
