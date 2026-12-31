FROM python:3.13-slim AS source
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates
WORKDIR /source
# Only materialize server code and native configuration, never the asset tree.
RUN git init && git remote add origin https://github.com/AcidCaos/socialemperors.git \
 && git fetch --depth=1 --filter=blob:none origin f642e0bae5a341f48e73b58f2e6d33a8436992c1 \
 && git sparse-checkout set --no-cone /LICENSE /bundle.py /command.py /constants.py \
    /engine.py /get_game_config.py /version.py /config/game_config_20120826.json \
    /config/patch/ /villages/ \
 && git checkout --detach FETCH_HEAD
COPY titles/social-empires/patches/ /patches/
RUN git apply /patches/*.patch && rm -rf .git

FROM python:3.13-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir jsonpatch==1.33 waitress==3.0.2 \
 && mkdir saves && chown 10001:10001 saves
COPY --from=source /source/ ./
COPY infra/python-adapter-kit/flash_arcade_adapter/ flash_arcade_adapter/
COPY titles/social-empires/adapter/ adapter/
COPY titles/social-empires/patches/frame_seeks.py ./patches/
COPY titles/social-empires/title.manifest.json ./
USER 10001:10001
EXPOSE 5051
CMD ["waitress-serve", "--listen=0.0.0.0:5051", "--threads=16", "--call", "adapter:create_app"]
