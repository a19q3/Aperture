#!/usr/bin/env bash
# Produce just the public interface and attributed media for GitHub Pages.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${APERTURE_FILMS:?Set APERTURE_FILMS to the directory containing demo.mp4 and testnet.mp4}"
for movie in demo testnet; do test -s "$APERTURE_FILMS/$movie.mp4" || { echo "Missing $movie.mp4"; exit 1; }; done
pnpm --filter @aperture/web exec vite build --mode showcase
dest=web/dist-showcase
mv "$dest/preview.html" "$dest/index.html"
mkdir -p "$dest/media/optics"
cp -r web/public/media/half "$dest/media/"
cp web/public/media/paranal-small.webp "$dest/media/"
cp web/public/media/optics/{vista-orion-small.webp,focus.json} "$dest/media/optics/"
sed -e 's|href="/"|href="../"|g' -e 's|href="/media/|href="./|g' web/public/media/credits.html > "$dest/media/credits.html"
cp "$APERTURE_FILMS/"{demo,testnet}.mp4 web/testnet.vtt "$dest/"
ffmpeg -y -v error -ss 42 -i "$dest/demo.mp4" -frames:v 1 -q:v 2 "$dest/film.jpg"
ffmpeg -y -v error -ss 24 -i "$dest/testnet.mp4" -frames:v 1 -q:v 2 "$dest/testnet.jpg"
touch "$dest/.nojekyll"
