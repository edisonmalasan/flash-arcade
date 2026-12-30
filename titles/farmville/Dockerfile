FROM python:3.12-bookworm AS source
WORKDIR /src
COPY titles/farmville/patches /patches
RUN git init && git remote add origin https://github.com/AcidCaos/farmvillage.git && \
    git fetch --depth=1 --filter=blob:none origin 2dc25ca24032041a8b68d299b861eb2d4d449653 && \
    git sparse-checkout set --no-cone /LICENSE /avatar.py /bundle.py /commands.py /constants.py /engine.py \
      /game_settings.py /items.py /player.py /quests.py /server.py /storage.py /version.py \
      /templates/play.html /villages/initial.json /villages/AcidCaos.json && \
    git checkout --detach FETCH_HEAD && \
    python /patches/apply.py

FROM python:3.12-slim-bookworm
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY titles/farmville/requirements.txt titles/farmville/title.manifest.json ./
RUN pip install --no-cache-dir -r requirements.txt && \
    mkdir saves cache && chown 10001:10001 saves cache
COPY --from=source /src/*.py /src/LICENSE ./
COPY --from=source /src/templates ./templates
COPY --from=source /src/villages ./villages
COPY infra/python-adapter-kit/flash_arcade_adapter ./flash_arcade_adapter
COPY titles/farmville/adapter ./adapter
USER 10001:10001
EXPOSE 5053
CMD ["python", "-m", "adapter"]
