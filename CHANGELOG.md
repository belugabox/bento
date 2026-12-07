# Changelog

## [1.1.0](https://github.com/belugabox/bento/compare/v1.0.0...v1.1.0) (2026-12-07)


### Nouveautés

* **maintenance:** compress the library at night, back up the database and check the archives ([d907417](https://github.com/belugabox/bento/commit/d907417e4ad81fa0f126e7815357da107836cb7a))
* **maintenance:** show the progress of the pass, the time and gain left, and the last passes ([9a65092](https://github.com/belugabox/bento/commit/9a65092e9d0f2b4d11e4dad38be0a67134390fcd))
* **maintenance:** skip a volume when its estimated gain is under 10 %, the same threshold as the real one ([ff558a5](https://github.com/belugabox/bento/commit/ff558a586b7785bee500069de485c758129a6f78))
* **update:** tell in the Version tab whether installing from Bento works, with a request that changes nothing ([820a311](https://github.com/belugabox/bento/commit/820a311630c962f7262faeee5b6304b9d0ea2d36))


### Corrections

* **maintenance:** never stay running when the task cannot start, and stop for an update after the volume in progress ([7bb835d](https://github.com/belugabox/bento/commit/7bb835da06489786fdb6491f78767cbabba1764a))

## [1.0.0](https://github.com/belugabox/bento/compare/v0.1.0...v1.0.0) (2026-12-04)


### Nouveautés

* **update:** Version tab in the settings: newer versions with their notes, install from Bento after a database backup, restart ([0af86ad](https://github.com/belugabox/bento/commit/0af86ad923e20bbc098ce5241808e88761ee85bb))


### Corrections

* **update:** lock the tasks from the check until Bento stops, so none starts while the image downloads ([e9e00f2](https://github.com/belugabox/bento/commit/e9e00f210e619d6acecabca327bd682e7ceca2b3))
