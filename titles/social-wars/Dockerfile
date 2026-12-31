FROM alpine:3.22 AS source
RUN apk add --no-cache git
WORKDIR /src
COPY titles/social-wars/patches/ /patches/
RUN git init && \
    git remote add origin https://github.com/AcidCaos/socialwarriors.git && \
    git fetch --depth=1 --filter=blob:none origin c3fceeb1f8e93734a293b9bc25ae6025656f6822 && \
    git sparse-checkout set --no-cone /LICENSE /bundle.py /command.py /constants.py \
        /engine.py /version.py /get_game_config.py /config/main.json /config/patch/ /mods/ /villages/ && \
    git checkout --detach FETCH_HEAD && \
    git apply /patches/command.patch

FROM python:3.13-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir jsonpatch==1.33 waitress==3.0.2 && \
    useradd --system --user-group arcade && mkdir saves && chown arcade:arcade saves
COPY --from=source /src/*.py /src/LICENSE ./
COPY --from=source /src/config ./config
COPY --from=source /src/mods ./mods
COPY --from=source /src/villages ./villages
COPY infra/python-adapter-kit/flash_arcade_adapter ./flash_arcade_adapter
COPY titles/social-wars/adapter ./adapter
COPY titles/social-wars/patches/frame_seeks.py ./patches/
COPY titles/social-wars/assets.manifest.json titles/social-wars/title.manifest.json ./
USER arcade
EXPOSE 5052
CMD ["sh", "-c", "exec python -m adapter --host 0.0.0.0 --port 5052 --public-url \"$PUBLIC_URL\""]
