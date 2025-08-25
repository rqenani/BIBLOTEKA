# Minimal Node runtime
FROM node:20-alpine

WORKDIR /app

# Install deps first (better caching)
COPY server/package.json ./package.json
RUN npm install --omit=dev

# Copy app
COPY server/ ./

# Port for Railway
ENV PORT=8080
EXPOSE 8080

CMD ["npm", "start"]