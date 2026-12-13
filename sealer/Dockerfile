# The Tunako Sign sealer: pyHanko behind a tiny HTTP server (app.py, standard library only). Stateless.
# Behind a TLS-intercepting proxy, trust its CA from outside this file: never bake a proxy or a CA in.
FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py seal.py ./
USER nobody
EXPOSE 5150
# Loopback by default; in a container it must listen on all interfaces, and SEALER_TOKEN should be set.
ENV SEALER_HOST=0.0.0.0 SEALER_PORT=5150
CMD ["python", "app.py"]
