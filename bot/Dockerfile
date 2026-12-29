FROM node:24-alpine
WORKDIR /app
RUN mkdir -p /var/lib/fourbot /run/fouravatar && chown node:node /var/lib/fourbot /run/fouravatar
COPY commands.mjs index.mjs poll.mjs avatar.mjs notifications.mjs ./
USER node
EXPOSE 3001
HEALTHCHECK --start-period=5s --interval=20s --timeout=4s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","index.mjs"]
