# Third-Party Notices

Claude Multi is an independent desktop application. It integrates with third-party software and accesses third-party online services. Those components are not owned by the Claude Multi project.

This document is informational. It does not grant permission to use third-party trademarks, software, APIs, websites, or services.

## Anthropic and Claude

Claude Multi loads the Claude web service at:

- https://claude.ai/
- https://www.anthropic.com/

Claude and Anthropic are names and/or trademarks of Anthropic. Claude Multi is not developed, endorsed, sponsored, or certified by Anthropic.

The application provides an interface for users to access the Claude website using their own accounts. It does not include an Anthropic API key or grant access to Claude. Users remain responsible for complying with Anthropic's current terms and policies, including any account, usage, and automation restrictions that apply.

Anthropic's terms are not an open-source software license for Claude Multi. They govern the applicable Anthropic services and the relationship between Anthropic and its users.

Official references:

- Consumer Terms of Service: https://www.anthropic.com/legal/consumer-terms
- Legal information: https://www.anthropic.com/legal

## DuckDuckGo Email Protection

Claude Multi includes an optional Duck Address integration. It communicates with DuckDuckGo-operated endpoints under:

- https://quack.duckduckgo.com/api

The integration is intended to let a user authenticate with DuckDuckGo Email Protection and request Duck Addresses. DuckDuckGo, Duck Address, and DuckDuckGo Email Protection are names and/or trademarks of DuckDuckGo. Claude Multi is independent and is not affiliated with, endorsed by, or sponsored by DuckDuckGo.

DuckDuckGo's services, servers, endpoints, accounts, and trademarks are not licensed to this project by this notice. The integration does not grant users any additional rights to DuckDuckGo services. Users must follow DuckDuckGo's current terms and applicable service rules. DuckDuckGo may change, restrict, or discontinue its endpoints or services at any time.

The DuckDuckGo terms of service are service terms, not an open-source license for Claude Multi:

- Terms of Service: https://duckduckgo.com/terms
- Privacy Policy: https://duckduckgo.com/privacy
- Email Protection information: https://duckduckgo.com/email/

## Software dependencies

The project uses the following direct development/runtime dependencies declared in `package.json`:

| Component | Purpose | License |
|---|---|---|
| Electron | Desktop application runtime | MIT |
| electron-builder | Packaging and installer generation | MIT |
| Rust standard library | Native Rust component | MIT OR Apache-2.0 |

The native Rust manifest currently declares no third-party Cargo dependencies.

Electron distributions also contain Chromium, Node.js, and other third-party components. Their individual notices and license texts remain applicable. Consult the license files shipped with the corresponding Electron distribution, including `LICENSES.chromium.html` where present, and the dependency metadata in `package-lock.json`.

The complete dependency tree can change when dependencies are updated. The license of each transitive dependency must be checked against the exact version installed or bundled for a release. This notice is not a substitute for those upstream license texts.

## Separation of rights

The Claude Multi License applies only to original project material owned by the project maintainer. It does not relicense Anthropic, Claude, DuckDuckGo, Electron, Chromium, Node.js, or any other third-party material.

Third-party names and marks are used only to identify the services and technologies with which the application is designed to work.
