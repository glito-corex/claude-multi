# Third-Party Notices

## About Claude Multi

Claude Multi is an independent desktop application created and maintained by its project owner, glito-corex. It is the owner's own project; it is not an Anthropic or DuckDuckGo product.

Claude AI was used as an AI-assisted development tool during the creation of Claude Multi. This does not make Anthropic the author, owner, publisher, or maintainer of Claude Multi, and it does not mean Anthropic endorses the application.

The application itself uses third-party online services:
- **Claude (Anthropic):** the AI service displayed inside Claude Multi. The application loads the official Claude website and the user accesses it with their own Claude account.
- **DuckDuckGo Email Protection (Duck Address):** the optional email-alias integration. Claude Multi connects to DuckDuckGo's service to authenticate the user's DuckDuckGo Email Protection account and manage Duck Addresses.

These integrations do not transfer ownership of Claude Multi or of any third-party service to the project owner. They also do not grant Claude Multi, its developer, or its users any additional rights over those services.

## Anthropic and Claude

Claude Multi loads the official Claude web service:

- https://claude.ai/

Claude and Anthropic are names and/or trademarks of Anthropic. Claude Multi is not developed, endorsed, sponsored, certified, or officially affiliated with Anthropic.

Claude is the AI service used within the application. Users interact with Claude through the official website and their own accounts; Claude Multi does not provide its own AI model, Anthropic API access, API key, or separate Claude subscription.

Using Claude through Claude Multi remains subject to Anthropic's current terms, policies, account rules, and usage restrictions. Users are responsible for ensuring that their use complies with those terms.

Official references:

- Consumer Terms of Service: https://www.anthropic.com/legal/consumer-terms
- Anthropic legal information: https://www.anthropic.com/legal

## DuckDuckGo Email Protection (Duck Address)

Claude Multi includes an integration for DuckDuckGo Email Protection, commonly used to create and manage Duck Addresses ending in `@duck.com`.

The integration communicates with DuckDuckGo's service endpoint:

- https://quack.duckduckgo.com/api

The user authenticates with their own DuckDuckGo Email Protection account. Claude Multi does not own, operate, or host DuckDuckGo's email-protection infrastructure.

DuckDuckGo, Duck Address, and DuckDuckGo Email Protection are names and/or trademarks of DuckDuckGo. Claude Multi is independent and is not affiliated with, endorsed by, or sponsored by DuckDuckGo.

The integration does not grant the project or its users any additional rights to DuckDuckGo's services, servers, endpoints, accounts, or trademarks. Use is subject to DuckDuckGo's current terms and service rules. DuckDuckGo may change, restrict, or discontinue its services or endpoints.

Official references:

- Terms of Service: https://duckduckgo.com/terms
- Privacy Policy: https://duckduckgo.com/privacy
- Email Protection: https://duckduckgo.com/email/

## Software dependencies

The project uses the following direct dependencies declared in `package.json`:

| Component | Purpose | License |
|---|---|---|
| Electron | Desktop application runtime | MIT |
| electron-builder | Packaging and installer generation | MIT |
| Rust standard library | Native Rust component | MIT OR Apache-2.0 |

The native Rust manifest currently declares no third-party Cargo dependencies.

Electron distributions also include Chromium, Node.js, and other third-party components. Their individual notices and license texts remain applicable. Consult the license files shipped with the corresponding Electron distribution, including `LICENSES.chromium.html` where present, and the dependency metadata in `package-lock.json`.

The complete dependency tree can change when dependencies are updated. The license of each transitive dependency must be checked against the exact version installed or bundled for a release. This notice does not replace upstream license texts.

## Separation of rights

The Claude Multi License applies only to original project material owned by the project maintainer. It does not relicense Claude, Anthropic, DuckDuckGo, Electron, Chromium, Node.js, or any other third-party material.

Third-party names and marks are used only to identify the services and technologies with which the application is designed to work.
