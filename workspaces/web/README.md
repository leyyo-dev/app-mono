<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                                                ░██
                                                                ░██
 ░██████  ░████████ ░████████        ░██    ░██    ░██ ░███████ ░████████
      ░██ ░██    ░██░██    ░██░██████░██    ░██    ░██░██    ░██░██    ░██
 ░███████ ░██    ░██░██    ░██        ░██  ░████  ░██ ░█████████░██    ░██
░██   ░██ ░███   ░██░███   ░██         ░██░██ ░██░██  ░██       ░███   ░██
 ░█████░██░██░█████ ░██░█████           ░███   ░███    ░███████ ░██░█████
          ░██       ░██
          ░██       ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 app
🟩 web
🟩 robots-txt
🟩 llms-txt
🟩 security-txt
🟩 api-catalog

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/app-web

The files a host is asked for at its root, so a service answers them instead of a 404: `/favicon.ico`,
`/robots.txt`, `/llms.txt`, `/llms-full.txt`, `/.well-known/security.txt` and
`/.well-known/api-catalog`. Put `WebHost` into the container next to `HttpServerHost`; a file of
the application in `src/assets/web/` wins over the default.

| Path                        | Standard    | Default                                                                  |
| --------------------------- | ----------- | ------------------------------------------------------------------------ |
| `/favicon.ico`              |             | Leyyo's icon                                                             |
| `/robots.txt`               | RFC 9309    | `User-agent: *` and `Disallow: /`                                        |
| `/llms.txt`                 | llmstxt.org | the service's name, text and version, and the API documents served       |
| `/llms-full.txt`            | llmstxt.org | with `WEB_LLMS_FULL=true`: the same with the documents' text             |
| `/.well-known/security.txt` | RFC 9116    | with `WEB_SECURITY_CONTACT`: `Contact`, `Expires`, the optional `Policy` |
| `/.well-known/api-catalog`  | RFC 9727    | a linkset: the API and its served documents                              |
