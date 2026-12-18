FROM node:22-alpine
WORKDIR /app
COPY package.json server.js rooms.js equity.js session.js handcards.js ./
COPY public ./public
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server.js"]
