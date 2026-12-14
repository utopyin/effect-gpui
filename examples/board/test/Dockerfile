# The published Linux shell is x86-64 and links against glibc 2.43.
FROM ubuntu:26.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libwebkit2gtk-4.1-0 libxkbcommon-x11-0 mesa-vulkan-drivers libvulkan1 \
    fonts-dejavu-core xvfb xauth xdotool && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:625b60ae33a0b62e366058a066b2e9ea8e1524b423e51ca75e2df8a9eef17e05 \
    https://github.com/longbridge/gpui-kit/releases/download/v0.13.0/gpui-shell-x86_64-unknown-linux-gnu.tar.gz /tmp/shell.tar.gz
RUN tar -xzf /tmp/shell.tar.gz --strip-components=1 -C /usr/local/bin \
    gpui-shell-x86_64-unknown-linux-gnu/gpui-shell && rm /tmp/shell.tar.gz
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openbox fonts-inter && rm -rf /var/lib/apt/lists/*
ARG BUILDARCH
ENV BUILDARCH=$BUILDARCH
COPY native.sh /test.sh
ENTRYPOINT ["xvfb-run", "-a", "bash", "/test.sh"]
