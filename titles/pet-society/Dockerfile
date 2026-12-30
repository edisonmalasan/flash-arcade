FROM alpine:3.22 AS source
RUN apk add --no-cache git
WORKDIR /src
COPY titles/pet-society/patches/ /patches/
RUN git init && \
    git remote add origin https://github.com/DexterX12/mascotsociety.git && \
    git fetch --depth=1 --filter=blob:none origin 1c6de796c53d36a701b2783eb84e47e7e23b4bdb && \
    git sparse-checkout set --no-cone /LICENSE /profile.pet /__init__.py /database.py /profile.py /utils/ /handling/ /constants/ && \
    git checkout --detach FETCH_HEAD && \
    git apply /patches/cloud-save.patch && \
    cp /patches/call_type_init.py handling/call_types/ && \
    rm -rf .git

FROM python:3.13-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir Flask==3.1.3 waitress==3.0.2 && \
    useradd --system --user-group arcade && mkdir saves && chown arcade:arcade saves
COPY --from=source /src/ ./mascotsociety/
COPY infra/python-adapter-kit/flash_arcade_adapter ./flash_arcade_adapter
COPY titles/pet-society/adapter ./adapter
COPY titles/pet-society/prepare_manifests.py titles/pet-society/assets.manifest.json titles/pet-society/title.manifest.json ./
USER arcade
COPY titles/pet-society/tests/native_smoke.py titles/pet-society/tests/test_grants.py ./
RUN python native_smoke.py
EXPOSE 5055
CMD ["python", "-m", "adapter"]
