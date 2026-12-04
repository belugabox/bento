# 🍱 Bento

Serveur de lecture et de gestion de mangas et BD : la famille y lit, l'admin y prépare et range les tomes. Voir la [spécification](docs/SPEC.md).

## Développement

Prérequis : Node 22 et pnpm 10.

```sh
pnpm install
cp apps/server/.env.example apps/server/.env
pnpm dev
```

- Appli : http://localhost:5173. Le client Vite renvoie `/api` vers le serveur, sur le port 3001.
- Données locales (base SQLite) : `apps/server/data/`, ignoré par Git.
- `pnpm test`, `pnpm lint`, `pnpm build`.

### Base de données

SQLite avec [Drizzle](https://orm.drizzle.team). Le schéma est dans `apps/server/src/db/schema.ts` et les migrations dans `apps/server/drizzle/`. Elles sont appliquées automatiquement au démarrage.

Après une modification du schéma, il faut générer la migration :

```sh
pnpm --filter server db:generate --name <nom>
```

Ne jamais modifier ni régénérer une migration qu'une base a pu appliquer, même en local (`pnpm dev` les applique dès qu'elles apparaissent) : Drizzle repère les migrations à jouer par leur date dans `drizzle/meta/_journal.json`, et une base qui l'a déjà appliquée tenterait de la rejouer, le serveur ne démarrerait plus. Toujours en générer une nouvelle.

## Configuration

Toute la configuration passe par des variables d'environnement :

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `3001` | Port HTTP |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` ou `error` |
| `DATA_PATH` | `./data` (`/config` dans Docker) | Base SQLite et couvertures |
| `LIBRARIES` | `[]` | Bibliothèques, en JSON : `[{"name":"Mangas","path":"/manga","type":"manga"}]`. Type `manga` ou `comics` : mode de lecture par défaut « Manga (gauche → droite) » ou « BD » |
| `SCAN_INTERVAL_MINUTES` | `30` | Scan automatique des bibliothèques (`0` = seulement au démarrage et à la demande) |
| `PUBLIC_URL` | — (requis) | Adresse publique de Bento : liens d'invitation, cookies `Secure` en HTTPS |
| `UPDATER_URL` | — | Service de mise à jour (voir « Mises à jour ») : `http://watchtower:8080` |
| `UPDATER_TOKEN` | — | Jeton partagé avec le service de mise à jour |
| `UPDATE_REPOSITORY` | `belugabox/bento` | Dépôt GitHub des versions, et image sur `ghcr.io` |
| `LIBRARIES_OFFLINE` | `0` | `1` : fichiers des bibliothèques absents (copie de la prod sur un poste). Ni alignement des bibliothèques sur `LIBRARIES`, ni scan (au démarrage, périodique ou demandé), ni mise à jour de nuit des fiches ; une pastille violette « Copie de la prod » à côté du logo et un liseré violet en haut de l'écran le rappellent. Sans cela, le premier scan croirait tous les tomes disparus et les effacerait de la copie |

### Parcourir une copie de la prod

Avec une copie du dossier de données de la prod (`bento.db` et ses fichiers `-wal` et `-shm`, `covers/`) dans `bento-prod`, à côté du dépôt (`PROD_COPY_PATH` pour un autre dossier), jamais celui du développement. Le serveur y applique les migrations de la branche et y ouvre des sessions : garder une autre copie pour recommencer.

```sh
pnpm prod-copy
```

Le build, puis le serveur sur le port 3200 (`PROD_COPY_PORT` pour un autre), en mode `LIBRARIES_OFFLINE`, sans le `.env` du développement pour ces variables (`apps/server/src/prodCopy.ts`).

Ouvrir `http://127.0.0.1:3200` (pas `localhost` : le cookie de session serait celui du serveur de développement) et se connecter avec son compte de la prod. Accueil, bibliothèque, fiches, statistiques et suggestions marchent ; les tomes ne se lisent pas (pages absentes, sauf celles déjà réduites dans `pages/`).

### Gestion des tomes (admin)

- **Brouillons** : les tomes déposés dans le dossier `_draft` d'une bibliothèque (par la synchro de beluga-box, par exemple) apparaissent dans « Brouillons » : l'icône en haut à droite indique le nombre de séries en attente. Chaque dossier forme une série ; un tome déposé seul à la racine de `_draft` forme la sienne. La liste rappelle la complétude de chaque future série (« 72 % », couleur de la pastille de l'éditeur, ce qui manque au survol), d'après ce qui est enregistré : seul le ComicInfo des tomes est lu, gardé en mémoire tant que le fichier ne change pas. « Archiver » (menu « ⋯ » de l'éditeur, à côté de « Remplir », avec « Compresser… » et « Supprimer du disque ») met un brouillon de côté, sans toucher à ses fichiers : il passe sous la liste repliée « Archivés (N) » et n'est plus compté en attente ; « Remettre en attente » l'en sort. « Supprimer du disque » efface après confirmation ses tomes (.cbz, .cbr, .pdf) et les autres fichiers de son dossier (images, .nfo…), puis le dossier s'il est vide ; un sous-dossier, qui forme son propre brouillon, reste.
- **Fichiers d'une série** (menu « ⋯ » de « Modifier la série ») : « Remettre en brouillon » déplace ses tomes dans `_draft/<dossier de la série>` (« Gantz (2) » si le nom est pris) et ouvre ce brouillon ; ses réglages (statut, mode de lecture, format, âge, parution, fiches, couverture) suivent le brouillon, et les lectures de chacun, les séances et les listes « À lire » reviennent aux tomes à la publication, même renommés. « Supprimer du disque » efface ses tomes, sans corbeille, après avoir tapé le nom de la série : les lectures sont perdues, le temps de lecture reste dans les statistiques. Les `.cbr` et les RAR déguisés en `.cbz` sont convertis au passage. Les PDF de scans (une image par page) sont convertis en `.cbz` en arrière-plan à l'ouverture du dossier, sans perte : les JPEG des pages sont repris tels quels (10 tomes, 1,1 Go : 6 secondes) ; « Conversion des PDF en CBZ… » s'affiche jusqu'à la fin, puis l'éditeur s'ouvre. Le PDF est supprimé une fois le `.cbz` complet ; un PDF de texte ou de pages composées est refusé et gardé, avec la raison.
- **Fusion des brouillons** : une série reçue un dossier par tome (« Gantz T01 », « Gantz T02 »…) est reconnue : même nom de série dans le ComicInfo, sinon le nom du dossier sans son numéro (« Gantz T01 [Team] » → « Gantz »), sans casse ni ponctuation. Un bandeau « 3 brouillons semblent être « Gantz » » propose « Fusionner » ; « Fusionner avec… » (menu « ⋯ » de l'éditeur) réunit à la main le brouillon ouvert et ceux qu'on choisit. Les fichiers rejoignent le premier dossier (un tome seul à la racine de `_draft` reçoit un dossier au nom de la série), qui garde ses réglages ; un fichier du même nom n'est jamais écrasé (il reste en place, signalé), et les dossiers vidés disparaissent.
- **Série existante** : « Ajouter à une série existante » rattache les tomes d'un brouillon à une série publiée : son nom et ses champs de série sont repris (auteurs, genres, éditeur), avec son format, son âge, son statut, son mode de lecture, sa parution, et son résumé sur le premier tome s'il n'en a pas ; les tomes rejoignent son dossier à la publication, même si celui-ci porte un autre nom. Un brouillon au nom d'une série publiée (sans casse) la choisit de lui-même à l'ouverture : les champs repris apparaissent modifiés, à enregistrer.
- **Tâches** : l'icône en haut à droite montre les tâches de fond en cours (scan, compression, publication, lecture des brouillons) et leur avancement.
- **Métadonnées** : on les complète à la main, ou avec « Remplir » : recherche de la série sur Manga-news, Wikipédia FR et Bedetheque à la fois (Bedetheque : BD, comics et romans graphiques, éditeur français, one shots ; chaque site peut être désactivé dans Réglages, onglet « Fiches en ligne ») (sur Wikipédia, mangas et bandes dessinées ensemble, quelle que soit la bibliothèque : un roman graphique comme « Asterios Polyp » est trouvé ; un nom rangé « Sculpteur (le) » est cherché « Le Sculpteur » ; sans résultat au même nom, une seconde recherche sans les points, que Manga-news et Bedetheque ne savent pas ignorer : « Dr. Stone » cherché « Dr Stone »), une fiche choisie de chaque côté (ou d'un seul), puis un tableau compare, champ par champ, la valeur actuelle et celles des fiches, une carte par champ (lisible sur téléphone) : chaque valeur différente n'y est qu'une fois, avec ceux qui la donnent (« Casterman — Actuel · Bedetheque » ; majuscules, accents et ponctuation ne comptent pas, un champ où rien ne change n'apparaît pas), et on garde l'une ou l'autre ; un long résumé se déplie (« Voir tout »). Un champ vide reçoit d'office la valeur du site préféré pour ce champ (Réglages, onglet « Fiches en ligne », tableau replié « Site préféré pour chaque champ »). Les noms de fichiers complètent ensuite le numéro et l'année de chaque tome (le titre, facultatif, n'est plus rempli) (ou seuls, sans fiche). La série garde le lien de ses fiches (sur la fiche série, en petit sous le résumé : « Sources : Manga-news · Wikipédia », pour tous les comptes) : « Mettre à jour » les relit et les compare de nouveau, sans recherche. Scénario, dessin et éditeur proposent les noms déjà connus de la bibliothèque ; ceux des fiches en reprennent l'écriture (sans casse ni accents, prénom et nom dans n'importe quel ordre), sinon les noms de famille en capitales (« Hiroya OKU ») sont remis en casse normale. « Publier » range chaque tome en `Série/Série #NN (Année).cbz` ; un brouillon remplace le même tome déjà publié (même série, même groupe, même numéro, quelle que soit l'année), jamais celui d'un autre groupe.
- **Parution** (édition d'origine) : champ de la série, gardé dans Bento comme le format et l'âge (« 2019 » en cours, « 2000 – 2013 » finie), saisi dans l'éditeur ou pris dans la comparaison de « Remplir » (ligne « Parution ») : Wikipédia (premier et dernier volume ; site préféré par défaut pour ce champ), Manga-news (année d'origine seule), Bedetheque pour une BD ou un comics (pas pour un manga : ses années sont celles de l'édition française). Montrée sur la fiche série et dans les détails des cartes (sinon, l'année du premier tome). Elle compte pour un point dans la complétude, à la place de l'année de chaque tome (qui n'y compte plus) ; un brouillon la transmet à sa série à la publication.
- **Note des lecteurs** : gardée dans Bento (jamais dans les fichiers) chaque fois qu'une fiche Manga-news (note des membres, sur 20) ou Bedetheque (moyenne des notes des albums, pondérée par leurs votes) est lue par « Remplir » ou « Mettre à jour », ramenée sur 5 avec son nombre d'avis. Elle suit les séries liées à ces fiches. La note d'une série est la moyenne de tous les avis (chaque site selon son nombre d'avis) : pastille « ★ 4,4 » sur la fiche série, avec la note de chaque site au clic ; dans l'aperçu des fiches de « Remplir » ; dans les détails des cartes en liste ; à la place du nombre de tomes quand la bibliothèque est triée « Mieux notés » ; tri « Note » dans la page « Séries ». Elle compte dans la complétude d'une fiche (« Note » manque tant qu'aucune fiche n'en a donné). L'éditeur montre la même pastille que la fiche série (« ★ 4,3 », détail par site au clic) ou « Pas de note », brouillons compris (la note suit leurs fiches). Triée « Mieux notés », la bibliothèque range par note (à note égale, la plus donnée d'abord ; sans note à la fin).
- **Titre et année de chaque tome** : après la comparaison (case cochée par défaut, quand une fiche Bedetheque ou Wikipédia est choisie), chaque tome reçoit son titre et son année d'après la fiche, rapprochés par type et numéro ; seuls les champs vides sont remplis. Bedetheque donne titre et année (dépôt légal) de chaque album ; sa page de série en montre 10, la page « Tout » n'est demandée que s'il y en a plus. Wikipédia donne l'année de sortie en France (modèles « TomeBD » de l'article ou de sa « Liste des chapitres de… », parties comprises). Manga-news ne donne pas ces informations sans une page par tome (trop de requêtes).
- **Tomes manquants** : les numéros de 1 au dernier tome paru absents de Bento, d'après la numérotation (trous) et le nombre de tomes parus des fiches liées (Manga-news, Bedetheque ; gardé à chaque lecture d'une fiche, relecture de nuit comprise). Quand elles ne disent pas le même nombre (une autre édition : Gantz en Perfect sur Bedetheque, l'édition normale sur Manga-news), la plus proche des tomes de Bento est retenue, et l'autre nombre est indiqué ; « Changer », sur la carte, fait suivre une fiche choisie (ou de nouveau la plus proche), gardé avec la série. Manga-news compte dans la série ses hors-séries et spéciaux (Death Note : « How to Read », 13e tome) : ceux de Bento en sont retirés ; Bedetheque les compte à part. Visibles de l'admin seulement, dans la page Séries : une ligne sur la carte (« Tomes manquants : 7, 13 à 15 (15 parus d'après Manga-news ; Bedetheque : 14) ») et un filtre « Tomes manquants ». Rien pour un one-shot, ni pour une série qui a des intégrales. 
- **Fiches proposées** (avec la mise à jour des fiches, la nuit) : pour une série sans fiche Manga-news (mangas seulement) ou Bedetheque, Bento cherche son nom sur le site, puis l'autre écriture (sans points, « Dr. Stone » cherché « Dr Stone » ; « & » pour « et », et l'inverse) s'il n'y a rien ; les fiches au même nom (sans majuscules, accents, ponctuation, article, « et » ni « & », « × » lu « x » : « Spy × Family » = « Spy X Family ») sont lues puis proposées dans Séries, avec ce qu'elles disent (auteurs, éditeur, tomes, année, « même auteur ») : « Lier » l'ajoute à la série (sa note, déjà relevée, suit), « Ce n'est pas elle » la refuse pour de bon. Rien n'est lié d'office. Une requête par passage, au même rythme que la relecture ; une série sans résultat est cherchée de nouveau après 90 jours, ou si son nom change.
- **Mise à jour des fiches** (Réglages, onglet « Fiches en ligne », en tête ; désactivée par défaut) : les fiches Manga-news et Bedetheque liées aux séries sont relues une fois par mois, la nuit (entre 2 h et 6 h, heure du serveur), une toutes les 10 minutes au plus en alternant les sites (rythme réglable : 5, 10, 15, 20, 30 ou 60 minutes), un refus (anti-robot, trop de requêtes) est réessayé une seule fois, à l'identique, comme pour « Remplir » (jamais contourné) ; s'il persiste, ou si le site est en panne, ce site seul fait une pause (1 h, puis 6 h, puis 24 h s'il refuse encore ; une réponse remet le compte à zéro), les autres continuent. Les réglages montrent chaque site en pause, jusqu'à quand et pourquoi. La note est mise à jour ; les autres changements (titre, statut, nombre de tomes, auteurs, éditeur, résumé, fiche disparue) ne sont pas appliqués mais signalés dans « Séries » (filtre « Fiches à revoir », « Tomes : 12 → 13 » sur la carte, bouton « Revoir » qui relit les fiches dans l'éditeur et les compare). Une fiche lue dans l'éditeur sert de nouvelle référence. « Lancer maintenant » fait un passage même le jour, au même rythme.
- **Groupes de tomes** : un champ libre « Groupe » par tome (colonne de l'éditeur, gardé dans le `StoryArc` du ComicInfo), avec les groupes déjà saisis sur les autres tomes en suggestion : « Part 1 - Rouge, Bleu et Jaune » (Pokémon, publié par parties), « Saison 6 - The Fighting » (Ippo), « Guides » pour des hors-séries. Chaque groupe a sa numérotation ; les groupes se suivent dans l'ordre naturel (« Part 2 » avant « Part 10 »), dans chaque type (tomes, hors-séries, spéciaux), et la lecture enchaîne de l'un à l'autre. La fiche série les montre en blocs (« Part 1 - Rouge, Bleu et Jaune », « Hors-séries — Guides »). Les noms de fichiers « (Part 1) - Rouge, Bleu et Jaune T01 », « Saison 6 », « Partie 4a », « Arc 2 » remplissent le groupe. Publication : `Série/Série - Groupe #NN (Année).cbz`. Pas de tomes manquants pour une série en groupes.
- **Éditeur des tomes** : le nom de chaque fichier montre ce qui le distingue des autres du dossier (sans ce qui leur est commun ni les étiquettes entre crochets) ; chaque tome tient en deux lignes : en haut le nom actuel et le futur nom côte à côte, coupés s'ils sont trop longs, et l'œil de l'aperçu ; en dessous les champs (groupe, type, numéro, titre, année), qui ne bougent plus quand un nom change. Un clic ou un toucher ouvre le nom complet, le futur emplacement et « Copier ». Le futur nom est raccourci de même (« → Part 1 - Rouge, Bleu et Jaune #01 (2014) »). Deux tomes de même numéro (même série, même type, même groupe), quelle que soit leur année, sont signalés (« Même numéro qu'un autre tome ») et empêchent la publication.
- **Hors-séries et spéciaux** : la colonne « Type » de l'éditeur (Tome, Hors-série, Spécial) est gardée dans le champ `Format` du ComicInfo ; chaque type a sa numérotation. Les noms de fichiers « HS01 », « Hors-série 1 », « SP01 », « Spécial 2 » sont reconnus, et la publication range en `Série HSNN (Année).cbz` et `Série SPNN (Année).cbz`. Ils sont à part : après les tomes sur la fiche série (sections « Hors-séries » et « Spéciaux ») et dans l'ordre de lecture.
- **One-shots et intégrales** : deux autres types de tome dans la colonne « Type » (champ `Format` : « One-shot », « Intégrale »). Ils comptent comme des tomes de la série (pas à part comme les hors-séries). Un one-shot n'a pas de numéro (le choisir vide le numéro et le désactive dans l'éditeur) : « One-shot » sur la carte et la fiche, bouton « Lire », pas de carte de tome sur la fiche, fichier `Série/Série (Année).cbz`. Une intégrale sans numéro est traitée de la même façon (« Intégrale »). Une intégrale est numérotée « Intégrale 2 » (« INT2 » en court), fichier `Série INT02`, et les noms « INT01 » ou « Intégrale 1 » sont reconnus (pas « Intégrale 10 tomes »).
- **Manga-news** : la fiche donne auteurs, éditeur VF, format (d'après le type ou le pays d'origine), genres (rangés d'après la liste : « Suspense » devient « Thriller »), thèmes, résumé, statut de parution en VF et âge conseillé, gardé tel quel (« 12+ »). Les pages sont lues à la demande, une à la fois, et gardées 10 minutes ; si le site affiche un contrôle anti-robot ou limite les requêtes, Bento refait une seule fois la même requête après 2 secondes (ces refus sont souvent ponctuels), puis s'arrête et propose Wikipédia. L'image de la fiche peut servir de couverture de série.
- **Format, âge, genres et thèmes** : une série a un format, obligatoire (on ne peut ni enregistrer ni publier sans), pris dans la liste des réglages (Manga, Manhwa, Manhua, Webtoon, BD, Comics au départ) ; son mode de lecture sert aux séries qui n'en ont pas choisi. Elle a un âge, pris dans la grille des réglages (Tout public, 8+, 10+, 12+, 14+, 16+, 18+ au départ), des genres pris dans une liste gérée par l'admin, et des thèmes libres (« espion, famille »). Format et âge sont gardés dans Bento ; l'âge écrit aussi dans le ComicInfo la classification la plus proche, plus stricte (12+ → « Teen », 13 ans), pour les autres lecteurs ; genres et thèmes vont dans `Genre` et `Tags` du ComicInfo. Les genres des anciens fichiers sont rangés à la lecture, sans réécrire les fichiers : « Humour » devient « Comédie », un âge (« Mature ») est retiré, un mot inconnu devient un thème.
- **Champs modifiés** : un champ changé et pas encore enregistré passe en orange ; son bouton ↶ montre la valeur d'origine au survol et y revient d'un clic. Un webtoon se lit par défaut en défilement, un manhwa ou une BD de gauche à droite.
- **Statut et mode de lecture** : une série est « en cours de parution » ou « terminée » ; son mode de lecture (BD, manga, webtoon) remplace celui par défaut. Format, statut et mode de lecture se règlent dans l'éditeur, dès les brouillons (ils sont appliqués à la série à la publication) ; le statut se remplit aussi depuis Wikipédia.
- **Fiches à compléter** : l'éditeur affiche « Fiche à N % » (la liste de ce qui manque au clic) et la taille totale des tomes ; la fiche série montre le pourcentage à l'admin tant qu'il n'est pas à 100 %. « Séries », dans la page Moi (avec le nombre de séries à classer), est une liste de travail en onglets, chacun avec son nombre : « À compléter » (fiche à moins de 80 %, ou sans format ou sans âge, donc masquée aux comptes limités), « Tomes manquants », « Fiches à revoir », « Fiches proposées », puis « Toutes ». Elle s'ouvre sur le premier onglet qui a du travail (sinon « Toutes ») ; l'onglet est dans l'adresse (les anciennes adresses `?filter=to-review`… ouvrent le leur). Une ligne par série : format, âge, statut, note ; tomes, taille, moyenne par tome et par page, date d'ajout ; une bulle « 83 % · Note, Année de 131 tomes » (ce qui manque y est écrit ; le détail au clic) ; « Remplir » (ou « Revoir ») et « Modifier ». Barre d'outils collée en haut : recherche, « Trier par » (fiche par défaut, nom, format, âge, statut, tomes, taille, taille par page, dernier ajout, note) et sens du tri ; dans « Toutes » seulement, le bouton « Filtres » (à classer, sans résumé, sans genre ; format ; statut ; fiches en ligne : aucune, sans Manga-news (mangas seulement), sans Bedetheque, sans Wikipédia, chacune avec son nombre de séries). « Traiter les N » ouvre la première série de l'onglet dans l'éditeur (recherche en ligne lancée, sauf pour les tomes manquants), les suivantes par « Enregistrer et suivante ». « Sélectionner » met une case sur chaque ligne (et « Tout ») et une barre en bas : « Format », « Âge » ou « Parution » pour toutes les séries cochées. Chaque carte dit ses fiches liées (« Fiches : Manga-news · Bedetheque », ou « Aucune fiche en ligne »). Un brouillon publié dans une série existante ajoute ses fiches à celles de la série (celle du brouillon l'emporte pour son site). « Remplir » ouvre l'éditeur avec la recherche en ligne déjà lancée (ou ses fiches relues), puis « Enregistrer et suivante » passe à la série d'après dans la liste de la page Séries telle qu'on l'a quittée (même tri, mêmes filtres) ; en haut à droite, « ← Séries (3 / 12) » y revient.
- **Séries publiées** : « Modifier les métadonnées » sur la fiche série. Si la série est renommée, « Renommer les fichiers » déplace les tomes, sans perdre la progression de lecture.
- **Compression** : « Compresser… » (menu « ⋯ » de l'éditeur) estime le gain de tous les fichiers en une fois (8 pages de 3 tomes, recompressées 4 à la fois ; le rapport obtenu vaut pour tous), puis recompresse les pages en arrière-plan sur le serveur : par défaut 2400 px de haut au plus, JPEG qualité 90 (modifiable dans les réglages). Un fichier n'est réécrit que s'il y gagne ; le ComicInfo est gardé. Sur un vrai tome de 258 Mo : −43 % en une trentaine de secondes (−52 % en qualité 85). Un fichier compressé garde ses réglages dans le commentaire de l'archive : avec des réglages au moins aussi forts, il n'est ni réestimé ni recompressé (sans gain, et la qualité baisserait).
- **Aperçu de lecture** : l'œil à côté du mode de lecture (ou de chaque tome) ouvre le tome dans le lecteur, dans le mode choisi, sans quitter l'éditeur. On y essaie les autres modes ; « Garder » reprend celui essayé dans l'éditeur (à enregistrer).
- **Couverture** : celle d'un tome, une page au choix, une image de l'appareil (choisie, déposée ou collée) ou l'image de l'article Wikipédia, avec un aperçu et un cadrage (haut, centre ou bas). Elle se choisit aussi dès les brouillons.
- **Articles** : le tri des séries ignore l'article en tête (« Le », « La », « Les », « L' », « Un », « Une », « Des », « The », « A », « An ») : « L'Attaque des Titans » est rangée à A. Le nom affiché ne change pas. Un nom de fichier « Boxer (The) T01 » donne la série « The Boxer ».

Bento écrit dans les fichiers (ComicInfo, rangement) : le conteneur doit pouvoir écrire dans les dossiers des bibliothèques.

### Modes de lecture

- **BD** : de gauche à droite.
- **Manga (gauche → droite)** : on tourne les pages vers la droite, mais en double page la première page est à droite, comme dans un manga.
- **Manga (droite → gauche)** : sens japonais, y compris pour tourner les pages.
- **Webtoon** : toutes les pages à la suite, en défilement vertical.

L'admin fixe le mode de chaque série dans « Modifier les métadonnées » (par défaut : manga de gauche à droite pour une bibliothèque de mangas, BD sinon) ; chacun peut le changer pour lui-même dans les réglages du lecteur.

Barre du bas : de part et d'autre du curseur, tome précédent et première page, dernière page et tome suivant (dans le sens de lecture : de droite à gauche, la fin est à gauche ; en webtoon, les tomes seulement), et le numéro de page à largeur fixe (le curseur ne bouge plus). Boutons du haut et du bas à taille tactile (44 px, pour la tablette). Les commandes disparaissent après 4 s sans y toucher, ou d'un toucher au milieu (pas en tournant la page), qui les rappelle aussi (elles restent tant que les réglages de lecture sont ouverts).

En fin de tome, pas d'écran de fin : page par page, la page suivante ouvre le tome suivant (s'il est lisible : en ligne, ou téléchargé ; sinon un message « Dernier tome de la série » ou « Tome suivant pas téléchargé ») ; en webtoon, un bouton « Tome suivant » sous la dernière page. Le retour reste dans la barre du haut.

- **Tome suivant prêt d'avance** : à 5 pages de la fin, la fiche du tome suivant, les dimensions de ses pages et ses 3 premières pages se chargent ; il s'ouvre sans attendre (en ligne ; un tome téléchargé est déjà sur l'appareil).
- **Planche des pages** : un toucher sur le numéro de page (en bas) ouvre toutes les vignettes du tome (300 px, six fois plus légères qu'une page, chargées au fil du défilement), la page en cours encadrée et amenée au milieu ; un toucher sur une vignette y saute. Pour un manga, la première page est en haut à droite. Hors ligne, les vignettes reprennent les pages téléchargées.
- **Progression dans la série** : au-dessus de la barre du bas, « Tome 5 · 5 / 10 · série lue à 43 % » (part des pages de la série), puis un segment par tome : lus pleins, celui ouvert entouré et rempli jusqu'à la page affichée, les autres vides, dans le sens de lecture (le premier tome à droite pour un manga). Un toucher sur un segment montre son tome (« Lu », « Lu à 40 % », « Pas commencé ») et « Ouvrir ». Au-delà de 40 tomes, une barre continue avec un repère sur le tome ouvert. En ligne seulement ; rien pour une série d'un seul tome.
- **Relecture** : « Relire » une série lue (fiche, menu ⋮) commence une relecture. « En cours » la suit : le tome relu en ce moment, ou le suivant à relire (« Relecture », « Tome 4 · à relire », bouton « Relire »), et la fiche propose « Reprendre la relecture · T4 ». Elle s'arrête d'elle-même au dernier tome relu, ou par « Arrêter la relecture » (fiche, menus ⋮ ; « Annuler » la reprend). Un tome lu le reste quand on le relit ; le lecteur le reprend à la page atteinte (un tome lu jusqu'au bout se relit depuis le début).
- **Écran allumé** : pendant la lecture, l'écran ne se met pas en veille ; après 10 minutes sans toucher l'appareil, il le peut de nouveau (une tablette oubliée sur le lecteur ne reste pas allumée toute la nuit).

### Accueil et listes

- **Navigation** : trois pages, Accueil, Bibliothèque et Moi. Sur un téléphone ou une tablette (écran tactile ou étroit), une barre d'onglets en bas de l'écran (cachée dans le lecteur), « Moi » avec son avatar ; sur un ordinateur, des liens dans l'en-tête et l'avatar qui mène à « Moi ». La loupe de l'en-tête ouvre la recherche de la bibliothèque. Chaque autre page commence par le même en-tête : en haut à gauche, une flèche retour vers sa page parente, puis son titre (et à droite ses actions). La fiche d'une série revient là d'où on l'a ouverte (l'accueil, ou la bibliothèque avec ses filtres et son tri) ; l'éditeur revient à la fiche, ou à la liste de la page Séries (même onglet, même tri) avec la place de la série (« 2 / 12 ») ; les pages ouvertes depuis Moi (compte, téléchargements, statistiques, pages d'administration) reviennent à Moi ; la fiche d'une personne revient aux statistiques. Une page ouverte commence en haut ; le retour arrière revient à la même position.
- **Accueil** : ce qui te concerne, en blocs sous un titre discret en petites capitales avec leur nombre et « Tout voir » (la bibliothèque déjà filtrée). D'abord « En cours » : le dernier tome lu en grand (couverture, « Tome 5 · page 45 / 190 », barre et « 4 tomes lus sur 10 · 43 % de la série » : l'avancement dans la série, pas dans le tome, bouton « Continuer », ou « Commencer » pour le tome suivant pas encore ouvert), les autres tomes à reprendre en petites lignes qui ouvrent le lecteur (« T5 · page 45 · 4 / 10 lus », barre de la série) : dessous sur un téléphone (six au plus), à côté de la grande carte sur une tablette ou un ordinateur (trois, en colonne ; la grande carte prend 7/12 de la largeur). Une série d'un seul tome dit « 5 % lu ». Puis des blocs d'une ligne de cartes (autant que la largeur en met) : « Nouveaux tomes » (pastille « +2 » : tomes ajoutés depuis ta dernière lecture), « À lire » (ta liste, sans les séries déjà lues), « Pour toi » (voir Suggestions), « Lu par la famille » (séries pas commencées que d'autres ont lues, leurs avatars sur la couverture, « Lu par Lou et Tom »), « Bien notés, jamais ouverts » (notées au moins 4 sur 5 par les sites, avec 10 avis ou plus, et qu'aucun compte n'a ouvertes, la note sous la carte), « Récemment ajoutés ». Une série n'est que dans le premier bloc qui la contient ; un bloc vide n'apparaît pas. En bas, « Toute la bibliothèque » : un éventail des couvertures des derniers ajouts, avec le nombre de séries et de tomes. En revenant à l'accueil, il s'affiche tout de suite, à la même position, puis se met à jour.
- **Pas pour moi** : dans le menu ⋮ d'une série pas commencée, la retire des suggestions (« Pour toi », « Lu par la famille », « Bien notés, jamais ouverts », et celles de la fiche série), pour soi seulement et sur tous ses appareils, avec « Annuler ». Elle reste dans la bibliothèque : le filtre « Pas pour moi » (« Ma lecture ») les retrouve, et le même menu propose « Remettre dans les suggestions ».
- **Suggestions** (calculées sur l'appareil, d'après les séries visibles) :
  - « Pour toi », sur l'accueil (« Tout voir » : la bibliothèque filtrée « Pour toi », chaque carte avec sa raison, les plus proches d'abord tant qu'aucun tri n'est choisi) : le profil de tes lectures (genres et thèmes des séries lues, pesés par les tomes lus ; une série finie compte plus, une série abandonnée, pas ouverte depuis 60 jours, bien moins), puis les séries pas commencées qui y ressemblent le plus, avec sa raison sous la carte, la première qui s'applique : même univers qu'une série lue (« Univers de Naruto » : son nom la contient, en mots entiers), même auteur (« Auteur de Gantz »), un genre ou un thème qui revient dans au moins trois séries lues (« Survie : tu en lis souvent »), sinon la série lue la plus proche (« Comme Spirale »). Même univers et même auteur la font aussi monter, même sans genre en commun. Rien tant que tu n'as rien lu ;
  - sous les tomes d'une série, « Du même auteur » (scénariste ou dessinateur en commun, sans casse ni accents ; « Tout voir » cherche l'auteur dans la bibliothèque), puis « Dans le même genre » (genres et thèmes partagés, les plus rares comptant davantage, un thème plus qu'un genre, même format en plus), avec les points communs sous chaque carte (« boxe · Sport »). Cartes un cran plus petites que la taille choisie dans « Affichage ». Les raisons ont deux lignes sous la carte, et le texte entier au survol ; les séries déjà lues en dernier.
- **Bibliothèque** : tout le catalogue. En haut, collés sous l'en-tête : la recherche, « Filtres » (avec leur nombre) et « Affichage » ; dessous, le nombre de séries et les filtres choisis en pastilles (un toucher en retire un, « Tout effacer »). Le tri, le groupement et « Lus masqués », quand ce n'est pas l'affichage par défaut (nom, sans groupement), sont rappelés en pastilles à la suite (« Tri : Ajouts récents », « Groupés : Format » ; la croix revient au défaut), et un point marque le bouton « Affichage ». Cartes : barre d'avancement pour une série commencée, coche grise pour une série lue, marque-page pour « À lire », pastille « +2 » pour les nouveaux tomes. Les vignettes utilisent une version réduite des couvertures, créée à la première demande.
- **Filtres** (tiroir en bas sur un téléphone, à droite au-delà) : ma lecture (à lire, à lire, pour toi, pas commencés, en cours, nouveaux tomes, lus, pas pour moi), format, genres et thèmes (avec leur nombre de séries), parution, « Lu par » (les autres comptes, même seuil que la fiche), téléchargées sur l'appareil. Plusieurs choix dans un filtre : l'un d'eux suffit ; les filtres se cumulent. Le bouton du bas dit combien de séries restent. Tout est dans l'adresse (`?genre=Action&genre=Drame`), et le retour arrière les garde.
- **Trier** (le tri dans l'adresse, le groupement gardé sur l'appareil) : tri (nom, ajouts récents, lus récemment, mieux notés, parution ; trié par note ou par parution, la note ou les années remplacent le nombre de tomes sous la carte), « Grouper par » (aucun par défaut ; lecture : « En cours », « À découvrir », « Déjà lus » ; format ; âge ; lettre, articles et accents ignorés, « # » pour les chiffres ; date d'ajout ; lecteur : « Lu par Léa » pour chacun, une série pouvant être dans plusieurs blocs).
- **Affichage** (gardé sur l'appareil) : grille ou liste, taille des cartes (glissière à cinq crans, aussi pour les tomes d'une série), couvertures seules, « Masquer les séries lues ». « Thème et affichage… » (page Moi) règle aussi la grille, la taille et les couvertures seules.
- **Liste** : sur une tablette ou un ordinateur, un tableau (couverture, série et auteurs, lecture avec sa barre, note, parution, statut), trié en touchant l'en-tête d'une colonne ; sur un téléphone, une ligne compacte par série (auteurs, format, année, âge, parution, genres).
- **Index A–Z** : trié par nom (sans groupement, ou par lettre), sur le bord droit d'une tablette ou d'un ordinateur ; un toucher va à la première série de la lettre, les lettres sans série sont grisées.
- **Moi** : en haut, ton avatar et ton nom, qui ouvrent « Mon compte » (identifiant, mot de passe, avatar), avec « Thème et affichage… » dessous ; la lecture de la semaine (vers « Mes statistiques ») ; « Sur cet appareil » (téléchargements, nombre de tomes et place prise), pour l'admin l'administration (Séries avec le nombre à classer, Brouillons avec ceux en attente, Statistiques, Comptes, Réglages) et « Voir comme un lecteur… », puis « Se déconnecter ».
- **Menu ⋮ des cartes** (en bas à droite) :
  - sur une série : lire, reprendre ou relire ; marquer comme lue, lue jusqu'à un tome, ou non lue (après confirmation) ; ajouter à « À lire » ou l'en retirer ; modifier la série (admin) ;
  - sur un tome à reprendre : le marquer comme lu, marquer la série lue jusqu'à ce tome ou en entier, le retirer de « Reprendre » (progression effacée), voir la série, la modifier (admin).
  - sur un tome de la fiche série : lire, continuer ou relire, lire depuis le début ; marquer comme lu ou non lu, lu jusqu'à ce tome (tomes seulement), effacer la progression ; utiliser comme couverture de la série et modifier la série (admin).
  - Chaque action affiche un message avec « Annuler » pendant quelques secondes : la progression revient exactement comme avant, ordre de « Reprendre » compris.
- **Recherche** : dans la bibliothèque (la loupe de l'en-tête y mène depuis n'importe quelle page) ; elle trouve les séries par nom, genre, thème ou auteur (scénario, dessin), sans casse ni accents.
- **« Lu par »** : sur la fiche série, les avatars des autres comptes qui en ont lu assez (part des pages de la série, 10 % par défaut, réglable dans Réglages, onglet Général), les plus avancés d'abord, à droite des boutons de lecture ; au clic, le nom de chacun, son dernier tome ouvert (« Tome 5, page 34 sur 200 », « Tome 5 lu ») et sa part de la série.
- **« À lire »** : le marque-page de la fiche série, propre à chacun ; ces séries ont leur bloc sur l'accueil et leur filtre dans la bibliothèque. (Les favoris ont été retirés.)
- La liste « à lire » suit une série renommée à la publication. (Les collections partagées ont été retirées.)

### Réglages (admin)

Depuis la page Moi, « Réglages », en plusieurs onglets :
- **Général** : qualité JPEG et hauteur maximale des pages pour la compression, intervalle du scan automatique (la variable `SCAN_INTERVAL_MINUTES` n'en donne plus que la valeur par défaut), apparence par défaut. Enregistrés ensemble.
- **Classement**, enregistré à chaque changement : les formats (ajouter, renommer, choisir le mode de lecture, supprimer : ses séries devront en choisir un autre), la grille d'âges proposée pour les séries et les comptes, et la liste des genres (ajouter, renommer, changer les autres noms reconnus, supprimer ou fusionner dans un autre ; un genre renommé garde son ancien nom comme autre nom reconnu).
- **Version** : version en cours, versions plus récentes avec leur journal, « Installer » et « Redémarrer » (voir « Mises à jour »).

### Migration depuis Kavita

Réglages, onglet « Kavita » (admin) : envoyer `kavita.db` (avec `kavita.db-wal` et `kavita.db-shm`, copiés depuis le dossier de configuration de Kavita, Kavita arrêté), voir ce qui serait repris, puis « Migrer ». Relançable : rien n'est repris deux fois.

- **Tomes** retrouvés par leur chemin dans la bibliothèque (Kavita et Bento lisent les mêmes fichiers) ; la liste des introuvables (renommés depuis le dernier scan de Kavita) est affichée.
- **Comptes** : chacun associé au compte Bento du même nom (sans casse ni accents), sinon créé « à activer » avec la limite d'âge de Kavita (modifiable), ou ignoré.
- **Progression** : tomes finis et page atteinte ; une lecture plus récente dans Bento est gardée. « Want to read » devient « À lire ».
- **Tomes sautés** (case à cocher) : les tomes jamais ouverts ou pas finis dans Kavita mais placés avant le dernier tome fini d'une série (premiers tomes lus ailleurs) sont marqués lus.
- **Dates d'ajout** (case à cocher) : la plus ancienne entre Kavita et Bento.
- **Temps de lecture** (case à cocher) : les séances de Kavita ; celles qu'il a estimées (minuit pile, environ une heure) seulement si on coche « Avec les séances estimées ».

Bento mesure aussi le temps passé dans son lecteur (temps entre deux pages, sans les pauses de plus de 2 minutes) : colonne « Temps » et tuile « Temps de lecture » des statistiques.

### Thème et affichage

Par défaut, Bento suit le mode du système (clair ou sombre) en violet ; l'admin change ce thème par défaut dans les réglages. Chacun peut choisir le sien depuis la page Moi (« Thème et affichage… ») : mode clair, sombre ou celui du système, et une couleur d'accent parmi douze. Ce choix est gardé sur l'appareil ; « Thème par défaut » y revient.

### Appli et plein écran

- **Sans réseau** : un service worker (`apps/client/sw/sw.js`, écrit au build avec la liste de tous les fichiers de l'appli) garde l'application sur l'appareil : Bento s'ouvre sans réseau, avec la dernière personne connectée sur l'appareil, et un bandeau « Hors ligne ». Les pages demandées passent par le réseau d'abord (4 s au plus). En développement (`pnpm dev`), pas de service worker.
- **Téléchargements** : « Télécharger » dans le menu ⋮ d'un tome de la fiche série, et, sur la fiche série, « Télécharger… » dans le menu « ⋯ » (à côté du marque-page, après « Marquer toute la série comme lue / non lue ») : une fenêtre propose « Le prochain tome », « Les 2, 3 ou 5 prochains tomes » (le tome à lire compris, mêmes choix que dans « Téléchargements », chacun avec ses tomes : « T4 à T6 »), ou « Tous les tomes pas lus » ; seuls les choix utiles sont montrés. Les pages (à la largeur de l'écran), la couverture et la fiche du tome vont dans le stockage du navigateur (Bento demande à le garder). « Téléchargements », dans la page Moi (« Sur cet appareil »), en trois parties : « Sur cet appareil » (une ligne par tome : téléchargement en cours avec sa barre, ou lecture et taille ; une corbeille sur chaque ligne, qui arrête aussi un téléchargement en cours ; « Supprimer les tomes lus », « Tout supprimer », place prise et libre), « Propositions » (les prochains tomes des 5 séries lues le plus récemment, pas encore sur l'appareil : « Télécharger » ou « Tout télécharger »), et « Automatique », à part, qui télécharge ces propositions tout seul. Une icône marque les tomes téléchargés sur la fiche série, un petit anneau ceux en cours de téléchargement ; pendant un téléchargement, un anneau d'avancement s'affiche aussi dans l'en-tête (il mène à « Téléchargements »). Ils sont effacés à la déconnexion, et quand un autre compte se connecte sur l'appareil ; pas de téléchargement en vue simulée.
- **Lecture hors ligne** : le lecteur prend les pages téléchargées d'abord (même avec du réseau) ; sans réseau, il lit la fiche du tome téléchargé, et la lecture faite sur l'appareil y est gardée. L'accueil hors ligne montre les tomes de l'appareil (« Sur cet appareil »). À la fin d'un tome, « Tome suivant pas téléchargé » si besoin. Sans réseau, le retour du lecteur mène aux tomes de l'appareil (« Retour aux téléchargements ») au lieu de la fiche série, et une fiche série ouverte sans réseau le dit, avec un lien vers ces tomes.
- **Téléchargements automatiques** (page « Téléchargements », réglage de l'appareil, désactivé par défaut) : télécharger tout seul les propositions, 1, 2, 3 ou 5 tomes par série (le tome en cours compris, réglage partagé avec les propositions), en Wi-Fi seulement si on veut (connu sur Android) ; « Effacer les tomes lus depuis 30 jours » (activé par défaut). Passage à l'ouverture de Bento puis toutes les 30 minutes, avec du réseau, et tout de suite après un changement du réglage.
- **Lecture sans réseau, envoyée plus tard** : pages atteintes et temps de lecture sont gardés sur l'appareil (`bento:pending`, la dernière page de chaque tome seulement), puis envoyés au retour du réseau ou à la prochaine ouverture, avec leur heure réelle : le serveur garde la lecture la plus récente (une lecture faite ailleurs entre-temps n'est pas écrasée), et « Reprendre » suit l'heure réelle. Effacés à la déconnexion.
- **Pages à la taille de l'écran** : le lecteur demande chaque page réduite à la largeur de l'écran (800, 1200 ou 1600 pixels réels, d'après son petit côté ; au-delà, la page d'origine), en WebP : environ trois fois plus légère. Le serveur calcule chaque page réduite une fois et la garde dans `DATA_PATH/pages` (2 Go au plus, les plus anciennes effacées) ; une nouvelle version du tome efface les anciennes.
- **Android (Chrome)** : menu ⋮, « Installer l'application » (ou « Ajouter à l'écran d'accueil »). Bento s'ouvre alors depuis son icône, dans sa propre fenêtre, sans barre d'adresse.
- **iPad, iPhone (Safari)** : bouton Partager, « Sur l'écran d'accueil ».
- **Plein écran** : dans le lecteur, le bouton à côté des réglages masque la barre du navigateur et la barre d'état ; « Plein écran à l'ouverture », dans les réglages de lecture, l'active au premier toucher. Le plein écran continue d'un tome au suivant, et s'arrête en quittant le lecteur. Safari sur iPhone ne le permet pas : installer l'appli donne alors le plus grand écran possible.
- L'icône de l'appli vient de `apps/client/public/icon.svg`, fond plein (Android la découpe, iOS remplace la transparence par du noir) ; les PNG de `public/icons/` en sont tirés (192, 512 et 180 px pour iOS). L'onglet du navigateur et la barre du haut ont la boîte seule, sur fond transparent (`src/assets/logo.svg`, servi avec une empreinte dans son nom : jamais d'ancien logo en cache). Les barres du système prennent la couleur du fond de l'appli (clair ou sombre).

### Statistiques (admin)

Depuis la page Moi : les chiffres de la bibliothèque en tête, puis trois onglets (gardés dans l'adresse, chacun chargé à son ouverture) : **Lecture**, **Bibliothèque** et **Classements**. L'avatar de chaque personne est à côté de son nom.

- **Lecture sur une période** (7 jours, 30 jours par défaut, 12 mois, tout ; gardée dans l'adresse) : temps de lecture, pages lues, tomes finis, lecteurs actifs ; graphique du temps de lecture par jour (par semaine sur 12 mois, par mois sur tout), une couleur par personne ; tableau par personne (temps, pages, jours de lecture, tomes finis).
- **Une année de lecture** : un carré par jour, plus foncé les jours où on a lu le plus (toute la famille, ou une personne sur sa fiche).
- **Moments de lecture** : jour de la semaine × heure. Seulement les séances lues dans Bento : Kavita ne donnait pas l'heure (ses séances commencent toutes à minuit).
- **Activité récente** : les derniers tomes ouverts, par qui.
- **Bibliothèque** : tomes ajoutés chaque mois ; formats (place sur le disque, séries, tomes) ; genres possédés face aux genres lus (part des séries et part du temps de lecture de la famille) ; éditeurs et auteurs les plus présents (une personne par nom, « A / B » compte pour deux) ; séries que personne n'a jamais ouvertes (les plus anciennes d'abord, avec leur taille) ; séries par tranche d'âge, statut des séries, et le bouton de scan de chaque bibliothèque.
- **Classements** (même période que la lecture) : séries les plus lues en temps, avec l'avatar de leurs lecteurs ; les séries les plus lues de chaque personne ; les mieux notés sur les sites (10 avis au moins) avec ce qu'en a fait la famille ; les bien notées (4 sur 5 au moins) que personne n'a ouvertes.
- **Fiche d'un lecteur** (un clic sur son nom) : temps, pages, tomes finis, séances et leur durée moyenne, pages par minute, jours d'affilée (en cours et record) ; son activité, son année et ses moments de lecture ; ses genres et formats préférés (temps de lecture) ; ses séries en cours, terminées et abandonnées (pas finies, pas ouvertes depuis 2 mois) ; son historique (20 derniers tomes, puis tout).
- **Bilan de l'année** (second onglet de la fiche) : temps, pages, tomes finis, jours de lecture, record de jours d'affilée, plus longue séance ; la série de l'année (avec sa couverture) et les quatre suivantes ; genre préféré, mois le plus lu, moment préféré (jour et heure), nouvelles séries découvertes, séries terminées dans l'année. Une année au choix parmi celles où la personne a lu (heure de l'appareil : une lecture le 31 décembre à 23 h 30 compte pour l'année qui finit).

### Mes statistiques (chacun)

Dans la page Moi, pour tous les comptes : sa propre fiche (lecture sur une période et bilan de l'année), comme celle que voit l'admin. Elle ne montre que les séries visibles par le compte (une série lue avant qu'on abaisse sa limite d'âge n'y apparaît plus, son temps de lecture reste compté) ; en vue lecteur, celle du compte simulé.


### Contrôle parental

- **Âge maximal** : l'admin le règle pour chaque personne dans « Comptes », depuis la page Moi, parmi les âges de la grille.
- **Âge d'une série** : celui choisi dans l'éditeur (grille des réglages), sinon la classification la plus restrictive de ses tomes (`AgeRating` du ComicInfo).
- **Comptes limités** : ils ne voient que les séries classées sous leur limite. Une série sans classification leur est masquée, partout : liste, fiche, tomes, pages, couvertures, « Reprendre la lecture ».
- **Admins** : ils voient tout. « Voir comme un lecteur… », dans la page Moi, leur permet de **voir l'appli comme un compte lecteur** (ses séries, ses lectures, sa liste « À lire », en lecture seule : rien n'est enregistré, les boutons qui modifient sont grisés) ou comme un lecteur fictif d'un âge donné ; une pastille orange à côté du logo (« Vue de Léa », ou « Vue jusqu’à 10 ans » ; l'icône seule sur téléphone) et un liseré orange en haut de l'écran le rappellent, sans pousser la page ; un toucher sur la pastille l'explique et propose « Revenir à la vue admin ».
- **Classifications** : les variantes du ComicInfo sont regroupées par âge (« 10 ans et + » regroupe « Everyone 10+ » et « PG », par exemple).

### Comptes et connexion

- **Comptes** : un identifiant (lettres, chiffres, `.`, `-`, `_` ; sans tenir compte des majuscules à la connexion), un mot de passe (8 caractères au moins), un avatar DiceBear « Clay » et un e-mail facultatif.
- **Invitations** : dans « Comptes » (page Moi), « Inviter » crée un lien pour un lecteur (avec son âge maximal) ou un admin, avec peut-être un identifiant proposé (modifiable à l'inscription). Bento n'envoie rien lui-même : le lien part par le menu de partage du téléphone, WhatsApp, texto, e-mail, ou se copie. Il sert une fois et vaut 7 jours ; les invitations en attente peuvent être annulées.
- **Invitations des lecteurs** (Réglages, onglet Général, « Les lecteurs peuvent inviter », désactivé par défaut) : un lecteur trouve « Inviter quelqu'un… » dans Moi, crée le même lien (identifiant facultatif) et voit ses invitations en cours et les comptes qui attendent ; deux au plus en attente. La page d'inscription dit qui invite. Le compte créé ne voit jamais plus que celui qui l'invite (son âge maximal) et ne peut pas se connecter avant d'être validé : dans Comptes (pastille sur le lien de Moi), « À valider » montre qui l'a invité, l'âge maximal se change avant « Valider » ; « Refuser » supprime le compte. L'admin voit aussi les liens des lecteurs dans « Invitations en attente » (« par Lou ») et peut les annuler. Supprimer un lecteur annule ses liens.
- **Mot de passe oublié** : l'admin crée un lien de nouveau mot de passe depuis le menu (⋮) du compte, envoyé de la même façon. L'admin y change aussi le rôle et supprime un compte (jamais le sien).
- **Avatar** : douze idées au hasard à côté de l'avatar (« Autres idées » pour en tirer d'autres), puis « Personnaliser », fermé au départ : un onglet par partie (corps, tête, motif, yeux, bouche) et les couleurs (corps, détails, fond), onglets de haut en bas. Tous les avatars bougent doucement (jamais si l'appareil réduit les animations). Un avatar d'avant reste tel quel et se modifie de la même façon.
- **Mon compte** (page Moi) : avatar, identifiant, e-mail, mot de passe (l'actuel est demandé).
- **Connexion** : page `/login`. Après 5 échecs en 15 minutes pour un identifiant, il faut attendre. Session de 30 jours dans un cookie `HttpOnly`, prolongée tant qu'elle sert. Mots de passe chiffrés par scrypt ; la base ne garde que l'empreinte des jetons de session et des liens. Seuls `/api/health`, `/api/appearance`, `/api/avatars/*` et `/api/auth/*` sont accessibles sans session.
- **Comptes venus de Pocket ID** (avant novembre 2026) : gardés avec leurs lectures, marqués « À activer ». Encore connectés, ils voient un bandeau qui mène à « Mon compte » ; sinon l'admin leur envoie un lien d'activation (même page que l'invitation, identifiant proposé d'après leur nom).
- **Secours** : au démarrage, si aucun admin n'a de mot de passe, le journal donne un lien pour en choisir un. `pnpm --filter server admin-link [identifiant]` (dans Docker : `node apps/server/dist/adminLink.js`) donne un lien de nouveau mot de passe pour un admin.

### Organisation des bibliothèques

- **Séries** : une série par dossier de premier niveau, par exemple `Spy x Family/Spy x Family #01 (2020).cbz`. Un tome rangé à la racine forme sa propre série, nommée d'après son ComicInfo ou son nom de fichier.
- **Numéro de tome** : il vient du ComicInfo (`Number`), ou à défaut du nom de fichier (`T05`, `Tome 5`, `Vol. 5`, `#05`).
- **Dossiers ignorés** : ceux qui commencent par `_` (comme `_draft`, les brouillons) ou par `.`.

## Déploiement

L'image est publiée sur `ghcr.io/belugabox/bento` : `:latest` et `:1.2.3` pour chaque version, `:main` à chaque push sur `main` (essais).

```yaml
services:
  bento:
    image: ghcr.io/belugabox/bento:latest
    restart: unless-stopped
    ports:
      - '3003:3001'
    environment:
      LIBRARIES: '[{"name":"Mangas","path":"/manga","type":"manga"}]'
      PUBLIC_URL: https://bento.belugabox.net
    volumes:
      - ./bento:/config
      - /BLK/Books/Manga:/manga
```

Le conteneur tourne avec l'utilisateur `node` : il doit pouvoir écrire dans `/config` et dans les dossiers des bibliothèques (gestion des tomes).

### Versions

Les versions suivent le [versionnage sémantique](https://semver.org/lang/fr/), d'après les commits (`feat:` → 1.1.0, `fix:` → 1.0.1). release-please tient à jour une PR « chore: release X.Y.Z » (numéros des `package.json`, `CHANGELOG.md`) ; la fusionner publie la version : tag, release GitHub, puis l'image `:X.Y.Z` et `:latest` quelques minutes plus tard. L'image d'une version peut être refaite à la main (Actions, workflow « Docker », « Run workflow » avec le numéro).

Le dépôt doit autoriser GitHub Actions à créer des PR : Settings → Actions → General → Workflow permissions → « Allow GitHub Actions to create and approve pull requests ».

### Mises à jour

Réglages, onglet « Version » : Bento compare sa version aux releases de GitHub (toutes les 15 minutes au plus, ou « Vérifier ») et montre le journal des plus récentes. « Installer » est possible quand l'image de la dernière version est prête, et que rien ne tourne (scan, compression, conversion) :
1. la base est copiée dans `/config/backups` (les 3 dernières copies gardées) : les migrations de la nouvelle version s'appliquent à son démarrage ;
2. le service de mise à jour télécharge l'image et recrée le conteneur, avec la même configuration ;
3. la page attend le retour de Bento puis se recharge. Les autres appareils se rechargent au retour sur l'appli (en quittant le lecteur pour qui lit).

Le service de mise à jour est [Watchtower](https://github.com/nicholas-fedor/watchtower) (le projet d'origine, `containrrr/watchtower`, est archivé), en mode HTTP seulement : il ne vérifie rien de lui-même, ne touche qu'aux conteneurs étiquetés, et seul Bento l'appelle, sur le réseau Docker interne (pas de port publié). Bento n'a pas accès à Docker. Dans le même compose :

```yaml
services:
  bento:
    image: ghcr.io/belugabox/bento:latest
    restart: unless-stopped
    labels:
      com.centurylinklabs.watchtower.enable: 'true'
    environment:
      # … variables de Bento, et :
      UPDATER_URL: http://watchtower:8080
      UPDATER_TOKEN: ${BENTO_UPDATER_TOKEN}

  watchtower:
    image: nickfedor/watchtower
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    environment:
      WATCHTOWER_HTTP_API_ENDPOINTS: update
      WATCHTOWER_HTTP_API_TOKEN: ${BENTO_UPDATER_TOKEN}
      WATCHTOWER_LABEL_ENABLE: 'true'
      WATCHTOWER_CLEANUP: 'true'
```

Le jeton (`BENTO_UPDATER_TOKEN` dans le `.env` du compose) : une longue chaîne au hasard, par exemple `openssl rand -hex 32`.

L'onglet indique si l'installation depuis Bento est prête : à chaque ouverture, Bento envoie au service une demande pour une image qu'aucun conteneur n'utilise (sans effet), et dit ce qui ne va pas (service injoignable, jeton refusé). Sans service de mise à jour, l'onglet signale quand même les nouvelles versions ; « Redémarrer » marche dans tout conteneur (Docker relance Bento grâce à `restart:`). En cas de problème après une mise à jour : arrêter Bento, remettre la copie de `/config/backups` à la place de `/config/bento.db` (sans les fichiers `-wal` et `-shm`) et revenir à l'image de la version précédente (`:1.2.3`).
