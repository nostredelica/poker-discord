FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY *.js *.html *.css ./
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server.js"]
