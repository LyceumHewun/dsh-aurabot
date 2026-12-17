# AuraBot · 大肥鱼

![AuraBot · 大肥鱼](assets/banner.svg)

AuraBot is a cross-platform chatbot framework for DeepSeek Harness. Give your bot a personality and a voice, let it remember what your friends like, and bring it into conversations on QQ, Telegram, and other platforms.

**[Read the docs →](https://aureth-labs.github.io/dsh-aurabot-qq-docs/)** · [Features](https://aureth-labs.github.io/dsh-aurabot-qq-docs/features/) · [FAQ](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/faq) · [简体中文](../README.md)

## Quick start

In DeepSeek Harness, open **Plugins → Add plugin**, paste the address below, then install and enable the V2 development build. The desktop app needs no separate Git installation.

```text
https://github.com/aureth-labs/dsh-aurabot/archive/refs/heads/v2.tar.gz
```

**Overview** checks for verified commits even when the version number stays the same. Use **Global settings → V2 framework version** to reinstall an available release. V2 keeps all final and Candy releases. Once a new beta is verified, only the latest beta package across all 2.x versions is retained. Older source tags remain available. The [V2 installer](https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-latest/aurabot.tgz) has a permanent download address.

The permanent `v2-latest/aurabot.tgz` address serves the same package as the current versioned release. Existing installation links still work. The `v2-development` entry provides update metadata for older clients.

[Installation guide](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/install-aurabot) · [Try the chat sandbox](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/sandbox) · [Connect a platform](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/platforms/)

## Development and contributions

Use the [`v2` branch of the main repository](https://github.com/aureth-labs/dsh-aurabot/tree/v2) for framework development and pull requests.

Locally, `pnpm install` checks npm's `latest` and `next` tags for the newest stable or RC version of Harness. Start with `pnpm dev`. Set `DSH_BIN` to pin an existing installation or `AURABOT_SKIP_HARNESS_UPDATE=1` to skip updates.

To update a local checkout, stop the instance, run `pnpm run upgrade` in the framework root, then restart with `pnpm dev`.

- [Write your first plugin](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/first-plugin) or browse the [API 3 reference](../packages/sdk/API.md).
- [Set up your development environment](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/develop-framework) to debug the framework and dashboard locally.
- Read the [contribution guide](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/contributing) before submitting code or documentation.
