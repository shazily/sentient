# Extends official n8n with one-time RSS workflow import (see sentient-n8n-bootstrap.sh).
FROM n8nio/n8n:1.74.0

USER root
COPY n8n/sentient-n8n-bootstrap.sh /sentient-n8n-bootstrap.sh
COPY n8n_workflows/rss-ingest.json /files/workflows/rss-ingest.json
RUN chmod +x /sentient-n8n-bootstrap.sh \
  && mkdir -p /files/workflows \
  && chown -R node:node /sentient-n8n-bootstrap.sh /files/workflows

USER node
ENTRYPOINT ["tini", "--", "/sentient-n8n-bootstrap.sh"]
CMD ["n8n", "start"]
