FROM python:3.11-bookworm AS build
WORKDIR /game
# Sparse checkout keeps client binaries and archived game data out of the image.
RUN git init -q && git remote add origin https://github.com/AcidCaos/raisetheempires.git && \
    git fetch --depth=1 --filter=blob:none origin 2065a43feaac21febbd4b376f783905ba012213b && \
    git checkout FETCH_HEAD -- ':(top,glob)*.py' RaiseTheEmpires.ini requirements.txt LICENSE \
      gamesettings-converted.json questsettings-converted.json allies templates/css templates/img \
      templates/home.html templates/ruffle.html templates/js/empires.js && rm -rf .git
COPY titles/empires-and-allies/patches /patches
RUN python /patches/apply.py && \
    sed -i -E '/^(libscrc|pyinstaller|pytest|setuptools)/d' requirements.txt && \
    python -m venv /venv && /venv/bin/pip install --no-cache-dir -r requirements.txt 'setuptools<81' gunicorn==23.0.0

FROM python:3.11-slim-bookworm
WORKDIR /game
ENV PATH="/venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY --from=build /venv /venv
COPY --from=build /game /game
COPY infra/python-adapter-kit/flash_arcade_adapter /game/flash_arcade_adapter
COPY titles/empires-and-allies/adapter /game/adapter
COPY titles/empires-and-allies/title.manifest.json /game/title.manifest.json
RUN mkdir /data && touch log.txt && chown 10001:10001 /data log.txt
USER 10001:10001
EXPOSE 5050
CMD ["gunicorn", "--workers", "1", "--threads", "8", "--bind", "0.0.0.0:5050", "empires_server:app"]
