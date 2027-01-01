# Changelog

## [0.2.17](https://github.com/AlxBiermann/fctry/compare/v0.2.16...v0.2.17) (2027-01-01)


### Features

* make task workflows configurable and ship T3 Code and herdr as agent plugins ([cd69014](https://github.com/AlxBiermann/fctry/commit/cd690145a1cd1895c922d0106f6494b3860aa1fb))

## [0.2.16](https://github.com/AlxBiermann/fctry/compare/v0.2.15...v0.2.16) (2026-12-22)


### Features

* **agents:** accept an optional steering prompt on start and resume ([23656e4](https://github.com/AlxBiermann/fctry/commit/23656e43887c7247022ea0313f516ab87283e375))
* **web:** fold processes, stages and checks without a measured figure on Stats ([519d38d](https://github.com/AlxBiermann/fctry/commit/519d38dd23c4c9a95f6bd6371f1ffba07fafb4d5))
* **web:** put cards that need you first and open Needs you rows with a click anywhere ([cfb1e59](https://github.com/AlxBiermann/fctry/commit/cfb1e5957d718b823c1e6c807a0ebfa58cc2ff1a))
* **web:** show the deciding fact, pull request and agent state on board cards ([e1c22bd](https://github.com/AlxBiermann/fctry/commit/e1c22bd9f782178342fb7659dab238fb068bd5da))


### Bug Fixes

* **web:** link the failing pull request and hide Start agent while a session is attached ([05b1fd3](https://github.com/AlxBiermann/fctry/commit/05b1fd3be94ce145ac731ce66ff2cff88bd54e52))
* **web:** mark a plugin in the hold colour only when it failed or lost its approval ([f875673](https://github.com/AlxBiermann/fctry/commit/f8756731bbf4e4ea1626ffbed7d13cc88bb0c78f))

## [0.2.15](https://github.com/AlxBiermann/fctry/compare/v0.2.14...v0.2.15) (2026-12-21)


### Features

* **feature-map:** create project maps and update them from committed diffs ([0c514ae](https://github.com/AlxBiermann/fctry/commit/0c514aeded14e9f62a199a4e00c6443a58953eb0))

## [0.2.14](https://github.com/AlxBiermann/fctry/compare/v0.2.13...v0.2.14) (2026-12-19)


### Features

* **board:** show agent activity and link directly to task runs ([af5ad78](https://github.com/AlxBiermann/fctry/commit/af5ad7818c6bc6d31824b9f0bc870c7a41bde03d))
* **plugins:** add feature maps and driver verification ([bb51c70](https://github.com/AlxBiermann/fctry/commit/bb51c7042a3f4d385580eb8c2a373317440eb818))


### Bug Fixes

* initialize plugin elements when switching views ([572eba5](https://github.com/AlxBiermann/fctry/commit/572eba5e01236a9796f4d91cec2398df47c0666f))
* **review:** resume approvals after gate reruns ([013dc66](https://github.com/AlxBiermann/fctry/commit/013dc662495164f56d1d05a792b8ff9db13fb51f))
* **skills:** carry user instructions through task execution and delegation ([7c485e4](https://github.com/AlxBiermann/fctry/commit/7c485e47b098fd0f0096ed536a45eb4c8ef963dd))

## [0.2.13](https://github.com/AlxBiermann/fctry/compare/v0.2.12...v0.2.13) (2026-12-14)


### Features

* show active agents, simplify action menus and allow proof removal ([ae237c2](https://github.com/AlxBiermann/fctry/commit/ae237c2adf8777153150afdd70eaf14019e6658e))

## [0.2.12](https://github.com/AlxBiermann/fctry/compare/v0.2.11...v0.2.12) (2026-12-14)


### Bug Fixes

* **github-security:** clarify the hierarchy of vulnerabilities, projects and details ([61fedd6](https://github.com/AlxBiermann/fctry/commit/61fedd6294038ae448acc1b5da4514fd509219d7))

## [0.2.11](https://github.com/AlxBiermann/fctry/compare/v0.2.10...v0.2.11) (2026-12-14)


### Features

* configure review rounds globally and per project ([58ae8ee](https://github.com/AlxBiermann/fctry/commit/58ae8ee830e15d845dae197000c2f031d6e1ca3f))
* **gate:** choose repository or user storage when initializing project gates ([861416f](https://github.com/AlxBiermann/fctry/commit/861416f77a01b4ef1cfa27761f85345247f16590))
* **tasks:** let humans override task state and control automation ([088ad91](https://github.com/AlxBiermann/fctry/commit/088ad913d096d976a9e43042cbf08c63fc8d2a93))
* use the factory robot icon in the app and on GitHub Pages ([f2abee4](https://github.com/AlxBiermann/fctry/commit/f2abee4f75c7d879e045a0076b0e53b7e283b8b3))
* **web:** refine the sidebar factory mark and wordmark ([9911fbc](https://github.com/AlxBiermann/fctry/commit/9911fbcb3e37d8d839b0ee8698b913aeb9d0164a))
* **web:** search sidebar projects by name or ID ([836871c](https://github.com/AlxBiermann/fctry/commit/836871c4869db4d34f3af08ff6fc0e7c4a8cee87))

## [0.2.10](https://github.com/AlxBiermann/fctry/compare/v0.2.9...v0.2.10) (2026-12-14)


### Features

* **core:** accept optional instructions in /fctry:continue ([f47ecf9](https://github.com/AlxBiermann/fctry/commit/f47ecf92568ad21295fae9976b1e00e0f6abc6ed))
* **github-security:** group dependency vulnerabilities by CVE or GHSA ([e1ecd1f](https://github.com/AlxBiermann/fctry/commit/e1ecd1f55bd8bcc41465877c2a7b6b315611e012))

## [0.2.9](https://github.com/AlxBiermann/fctry/compare/v0.2.8...v0.2.9) (2026-12-14)


### Features

* add GitHub Security triage and agent tasks for Dependabot alerts ([e589149](https://github.com/AlxBiermann/fctry/commit/e589149de11487a3cee60d40d9892499a05a790c))
* filter and group Maintain updates and browse project folders ([97f86de](https://github.com/AlxBiermann/fctry/commit/97f86dec98fdba00fd927faee2768e96902091b8))

## [0.2.8](https://github.com/AlxBiermann/fctry/compare/v0.2.7...v0.2.8) (2026-12-13)


### Features

* control task agents via ACP, Pi RPC and herdr ([5adae88](https://github.com/AlxBiermann/fctry/commit/5adae88e6c0d64258d86e876d93f88db6a584c77))

## [0.2.7](https://github.com/AlxBiermann/fctry/compare/v0.2.6...v0.2.7) (2026-12-12)


### Bug Fixes

* harden proofs, plugins and home files; faster board, dashboard and stats ([4a4960e](https://github.com/AlxBiermann/fctry/commit/4a4960e564827165cf807e4343b2c6c65a7be976))

## [0.2.6](https://github.com/AlxBiermann/fctry/compare/v0.2.5...v0.2.6) (2026-12-11)


### Features

* add the retro entry skill (/fctry:retro) ([838200a](https://github.com/AlxBiermann/fctry/commit/838200a7e4b22a268ff22a8066b748ae364b2f6f))

## [0.2.5](https://github.com/AlxBiermann/fctry/compare/v0.2.4...v0.2.5) (2026-12-11)


### Features

* plugin events, signals and board actions; GitHub sync on open and from the board ([2ece1b5](https://github.com/AlxBiermann/fctry/commit/2ece1b5a65aec3f17f3920b2eb6786cb856c06de))


### Bug Fixes

* **web:** cap columns that long text squeezed ([dbc61ac](https://github.com/AlxBiermann/fctry/commit/dbc61ac8524126da3d53f9f2ecbba12d815d211c))

## [0.2.4](https://github.com/AlxBiermann/fctry/compare/v0.2.3...v0.2.4) (2026-12-11)


### Features

* compare changed images visually in the Changes tab ([889b941](https://github.com/AlxBiermann/fctry/commit/889b941ae93065bc342a50e46b080680d1f92e23))
* fctry update and a new-release notice in the web app ([9e72535](https://github.com/AlxBiermann/fctry/commit/9e72535a4b88ba585c3d8ed9400f5da66fb25085))

## [0.2.3](https://github.com/AlxBiermann/fctry/compare/v0.2.2...v0.2.3) (2026-12-11)


### Features

* gate entry skill that sets up a project's .fctry/gate.json ([31c08fe](https://github.com/AlxBiermann/fctry/commit/31c08fe72eee98257ab73de8c9abc04887412e59))

## [0.2.2](https://github.com/AlxBiermann/fctry/compare/v0.2.1...v0.2.2) (2026-12-11)


### Bug Fixes

* **plugins:** shipped plugins keep their approval through fctry updates ([1e18e5e](https://github.com/AlxBiermann/fctry/commit/1e18e5e9f3246ca37d475f4c1db993eb23496714))

## [0.2.1](https://github.com/AlxBiermann/fctry/compare/v0.2.0...v0.2.1) (2026-12-11)


### Features

* plugin settings pages under Settings, Plugins ([fcbc4b6](https://github.com/AlxBiermann/fctry/commit/fcbc4b6219669ce1dd2bda49116ae06e5bd86d6d))


### Bug Fixes

* **web:** one event stream for all tabs, so many open tabs no longer stall every request ([98a1b1c](https://github.com/AlxBiermann/fctry/commit/98a1b1ce5b2c9cf9fc6c29fd9b0ba472fb1d23c2))

## [0.2.0](https://github.com/AlxBiermann/fctry/compare/v0.1.5...v0.2.0) (2026-12-10)


### Features

* fix process, open questions, plugin SDK, notify and sessions plugins, board filter, palette ([876662e](https://github.com/AlxBiermann/fctry/commit/876662e411bf6e0879f16f0398de0fafcc201974))
* Notifications tab in Settings with the desktop notifications of the notify plugin ([4f394a4](https://github.com/AlxBiermann/fctry/commit/4f394a499a336fd0176224436a846c20152f0cd7))
* plugin buttons: a plugin declares buttons for its page that run its own commands ([38caf1b](https://github.com/AlxBiermann/fctry/commit/38caf1b451b0779b6f8987cb64deab0355d2f678))


### Bug Fixes

* a task that was cancelled or paused meanwhile no longer moves, and an agent cannot change the base ref of the gate ([0753a66](https://github.com/AlxBiermann/fctry/commit/0753a6603fec9d941354d95b8596d45654947168))
* CLI calls from an agent or a script count as agent, not as human ([b88af05](https://github.com/AlxBiermann/fctry/commit/b88af05e465e98fded090d8fb9627136000f72b7))
* the plugin page offers Approve for an enabled plugin whose files changed ([fb6befb](https://github.com/AlxBiermann/fctry/commit/fb6befbcce8684f86fc6c2e3a36fae5148b146da))


### Miscellaneous Chores

* release 0.2.0 ([6ca4541](https://github.com/AlxBiermann/fctry/commit/6ca4541de6e94909b2d91deebd76a256124a6fba))

## [0.1.5](https://github.com/AlxBiermann/fctry/compare/v0.1.4...v0.1.5) (2026-12-10)


### Features

* agent harness as a command line, agents per process role and model hints per stage ([c480fcb](https://github.com/AlxBiermann/fctry/commit/c480fcbd3edbdc0360e5504189d1a48739d63c44))
* **site:** hero board with one lit card and the install command as the way in ([0b10110](https://github.com/AlxBiermann/fctry/commit/0b10110b99f01915018b36bd94da62187890976d))

## [0.1.4](https://github.com/AlxBiermann/fctry/compare/v0.1.3...v0.1.4) (2026-12-10)


### Features

* knowledge base plugin, plugin entry skills and brief notes ([19f5105](https://github.com/AlxBiermann/fctry/commit/19f5105636a51ffbc12cb87cd1e91de6cf44b865))
* project list as an accordion and default settings for new projects ([20a32d5](https://github.com/AlxBiermann/fctry/commit/20a32d5e22e5453a80347c948938cf1d5d1e48d1))
* **web:** footer with a link to the repository on GitHub ([d8c4a1f](https://github.com/AlxBiermann/fctry/commit/d8c4a1f019989f93ca397838a7d1502ef012db5e))


### Bug Fixes

* **web:** long content wraps or scrolls in its own box instead of widening the page ([12d491f](https://github.com/AlxBiermann/fctry/commit/12d491ffef2314ba2914f8bd0ca057bf26a6f07b))
