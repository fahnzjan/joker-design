#!/bin/sh
# Install a CPU-only whisper.cpp CLI and the two local models used for subtitles.
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p .whisper

fetch() {
    curl -fLsS --retry 2 "$1" -o "$tmp/$2"
    (cd "$tmp" && printf '%s  %s\n' "$3" "$2" | shasum -a 256 -c -)
}

if ! command -v cmake >/dev/null 2>&1; then
    python3 -m venv "$tmp/env"
    "$tmp/env/bin/python" -m pip install cmake==3.31.6
    PATH="$tmp/env/bin:$PATH"
fi
fetch https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.8.2 whisper.tgz \
    bcee25589bb8052d9e155369f6759a05729a2022d2a8085c1aa4345108523077
tar -xzf "$tmp/whisper.tgz" -C "$tmp"
cmake -S "$tmp/whisper.cpp-1.8.2" -B "$tmp/build" -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
    -DGGML_METAL=OFF -DGGML_OPENMP=OFF -DGGML_NATIVE=OFF
cmake --build "$tmp/build" --config Release --target whisper-cli -j 4
fetch https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin ggml-small-q5_1.bin \
    ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb
fetch https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin ggml-silero-v5.1.2.bin \
    29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf
mv "$tmp"/ggml-*.bin "$tmp/build/bin/whisper-cli" .whisper/
