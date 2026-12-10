# Passation à Claude — Seshat / impasse-signaux / conj58

> Écrite le 2026-12-07 par l'agent précédent (DeepSeek V4.1 Flash) pour reprendre le travail sans
> relire tout l'historique. Elle décrit l'état, les règles, l'environnement, les corrections déjà
> faites, les défauts connus et le flux de travail à suivre. Le registre versionné reste
> `plans/seshat-plan-ledger.md` : en cas de désaccord, le registre et le journal du run priment.

---

## 0. Résumé exécutif

- **Objectif** : terminer et revoir le travail « impasse-signaux » (IS0–IS9, Ruling 49) de la PR #13,
  corriger les boucles et les garde-fous trop sévères, puis réussir le **premier vrai test** :
  réfuter la conjecture 58 de *Written on the Wall II* (`¬ WrittenOnTheWallII.GraphConjecture58.conjecture58`)
  avec un plafond total de **1,00 $US**.
- **Budget** : approuvé 1,00 $ ; dépensé ≈ **0,8833 $** ; **restant ≈ 0,1167 $**. Aucune dépense
  supplémentaire sans accord explicite de Kyllian.
- **État du travail** : toutes les corrections gratuites demandées sont faites, testées, commitées
  et poussées. **Aucune preuve Lean de `¬ conjecture58` n'existe encore** ; `conjecture58` est
  toujours `open`. Le seul résultat certifié est un lemme de lien tautologique (voir §8–9).
- **Dernier run** (`runs/conj58-refute-4`) : 0,0845 $, 26 tours, 25 impasses (22 à 0,00 $), 13
  sessions, 20 vérifications Lean, aucune preuve. Il a révélé un dernier bug de boucle (le garde-fou
  « dry impasse » ne s'appliquait jamais aux campagnes `digest`) ; il est corrigé au commit
  `ceb15a7` et poussé.
- **Ce qui manque** : une vraie formalisation Lean du contre-exemple (ou de la conjecture). C'est un
  travail de preuve, pas d'infrastructure. Voir §10–11.

---

## 0 bis. Mise à jour du 2026-12-09 (Claude) — à lire avant le reste

- **conj58 n'est plus un problème ouvert.** formal-conjectures amont l'a réfutée le 2026-06-17
  (PR #4132, `c5234e6`, contre-exemple de 79 sommets : `K_{3,3}` relié à `K_73` par un sommet,
  M. Firsching et G. Žužić). Notre banc est épinglé à `bench-v1-lean4.27.0` (mai 2026), d'où le
  statut `open` local. Les campagnes conj58 testaient donc une **redécouverte**, pas une recherche.
  `conj58-long-1` avait retrouvé seul la même famille à 79 sommets ; le graphe de 31 sommets de
  `refute-2` est plus petit que celui de l'amont.
- **L'énoncé amont est en univers 0** (`¬ ∀ (α : Type) … [DecidableRel G.Adj] (_hG : G.Connected), …`).
  `Conj58Sketch.not_conjecture58_upstream_form` (ajouté à `plans/conj58-counterexample-formal.lean`)
  le prouve depuis `Fin 31` ; compilé en Lean 4.27.0 contre les définitions épinglées, axiomes
  standards seulement. Le transport `ULift` du §11 bis ne sert plus qu'à l'énoncé polymorphe épinglé.
  Non vérifié : les définitions amont plus récentes (#4061) sous Lean 4.33.1.
- **Retiré du plan** : dépenser le reliquat (≈ 0,1167 $) sur conj58 ; le « premier vrai test sur un
  problème ouvert » doit viser un problème que `drift --open` ne liste pas.
- **Ajouté** : `harness-bench drift --checkout ÉPINGLÉ --upstream RÉCENT [--open] [--index F] [--json]`
  (documentation/bench.md, « Drift »). Le 2026-12-09 : 260 des 1030 problèmes ouverts au tag ne le
  sont plus en amont (234 résolus, 25 disparus, 1 `textbook`).
- Les chemins `/tmp/opencode/...` cités plus bas n'existent plus sur la machine ; les fichiers utiles
  sont versionnés dans `plans/` et `runs/`.

---

## 1. Où est quoi

| Élément | Chemin |
|---|---|
| Répertoire de travail principal (non-git ; `runs/`, `fc-bench/`, `.env`) | `/home/devos/Projects/Seshat` |
| **Worktree autoritaire du code** | `/home/devos/Projects/Seshat/wt-integrate-impasse` |
| Branche locale | `integration/impasse-is7-is9` |
| Branche poussée / PR #13 | `claude/project-thread-h60gyw` sur `https://github.com/Kdevos12/seshat.git` |
| Registre des décisions | `wt-integrate-impasse/plans/seshat-plan-ledger.md` |
| Environnement Lean construit (Lean 4.27.0 + Mathlib + FormalConjectures) | `/home/devos/Projects/Seshat/seshat/lean/env/base` |
| Serveur Lean Kimina local | `http://127.0.0.1:8000` (démarré par `pr8-night/helpers/kimina-watch.sh`) |
| Conjecture cible | `fc-bench/FormalConjectures/WrittenOnTheWallII/GraphConjecture58.lean` |
| Esquisse Lean (10 trous `sorry`) | `/tmp/opencode/conj58-sketch/Counterexample58.lean` |
| Esquisse texte (celle passée aux runs) | `runs/conj58-counterexample-sketch.txt` |
| Vérifications Lean réelles du twin | `/tmp/opencode/twinlink/LinkReal.lean`, `/tmp/opencode/twinlink/Compose.lean` |

Les runs sont dans `runs/conj58-*` ; chacun contient `journal.jsonl` (source de vérité, chaîne de
hachage vérifiée), `RESULT.md`, `report.md`, `campaign/digest.md`, `config.json`, `projection.sqlite`.

---

## 2. Règles de confiance (non négociables)

1. **Seul `validate` change le statut d'une affirmation.** Rien d'autre (ni un modèle, ni un agent,
   ni un script) n'écrit `proved`/`refuted`.
2. **Seul le rejeu noyau du certifieur** (`lean.certify`/`lake`) fait passer une affirmation à
   `proved` ou `refuted`.
3. **Un impasse est une décision d'ordonnancement, jamais un statut.** Il ne doit jamais écrire
   `open`/`proved`/`refuted`.
4. **Ne jamais éditer `journal.jsonl` à la main.** Pour intervenir : commandes `hint`, `sign`,
   `steer`, `resume` ; le journal est verrouillé pendant qu'un processus travaille.
5. Toute affirmation nouvelle reste `open` tant que le certifieur n'a pas rejoué sa preuve.
6. Ne pas contourner le budget : le plafond de 1,00 $ est une décision de Kyllian, pas un réglage.

---

## 3. Budget

| Run | Dépensé | Note |
|---|---:|---|
| `conj58-refute-1` | 0,4368 $ | premier essai réel |
| `conj58-refute-2` | 0,0664 $ | a trouvé le contre-exemple informel ; check Sage cassé |
| `conj58-refute-3` | 0,2956 $ | M12 sur un twin malformé ; 12 tentatives |
| `conj58-refute-4` | 0,0845 $ | 26 tours, boucle d'impasse à 0,00 $ |
| **Total** | **≈ 0,8833 $** | **restant ≈ 0,1167 $** |

Les runs `conj58-long-1` (0,49 $) et `conj58-long-2` (0,10 $) sont des explorations antérieures,
hors du plafond de 1,00 $ du premier test réel.

**Règle** : ne rien lancer qui puisse dépasser le restant. Pour un nouveau run, mettre
`--max-usd` ≤ restant et vérifier après coup le total dans `RESULT.md` (« Spent $X of $Y »).
Demander l'accord de Kyllian avant toute dépense.

Pour recalculer le total exact depuis les journaux :

```bash
cd /home/devos/Projects/Seshat
python3 - <<'PY'
import json, glob
total = 0.0
for p in sorted(glob.glob('runs/conj58-refute-*/journal.jsonl')):
    usd = None
    for line in open(p):
        e = json.loads(line); d = e.get('data', {})
        if e.get('type') == 'campaign.stopped': usd = d.get('usd', usd)
    if usd is not None:
        print(p, usd); total += usd
print('total', total)
PY
```

(`refute-2` n'a pas de `campaign.stopped` : c'était un `solve`, pas une campagne ; son montant est
dans `runs/conj58-refute-2/RESULT.md`.)

---

## 4. Environnement et secrets

Ne jamais afficher les valeurs des clés. Les fichiers :

| Fichier | Contenu utile |
|---|---|
| `/home/devos/Projects/Seshat/.env` | `DEEPSEEK_API` (l'API du modèle) |
| `/home/devos/Projects/kimina-lean-server/.env` | `LEAN_SERVER_API_KEY` (clé du serveur Kimina local) |
| `wt-integrate-impasse/.env.example` | noms attendus : `DEEPSEEK_API_KEY`, `LEAN_SERVER_API_URL`, `LEAN_SERVER_API_KEY`, `SESHAT_MODEL` |

**Piège vécu** : le harness attend `DEEPSEEK_API_KEY`, le fichier utilisateur fournit
`DEEPSEEK_API` ; et le serveur Kimina local exige `LEAN_SERVER_API_KEY` (sinon
`HTTP 401: {"detail":"Missing API key"}`). Le run `refute-4` a d'abord échoué ainsi en 0,00 $
(code de sortie 1). Le lancement correct exporte les deux :

```bash
cd /home/devos/Projects/Seshat/wt-integrate-impasse
set -a
. /home/devos/Projects/Seshat/.env
. /home/devos/Projects/kimina-lean-server/.env
set +a
export DEEPSEEK_API_KEY="$DEEPSEEK_API"
export SESHAT_LEAN_ENV_DIR=/home/devos/Projects/Seshat/seshat/lean/env
export LEAN_PROJECT_DIR=/home/devos/Projects/Seshat/seshat/lean/env/base
export LEAN_ENV=base
```

`config/hosts/sandboxed.json` est **gitignoré** ; sur cette machine il contient déjà le
`compute.python` ajouté pour le contre-exemple (Sage préparse `1` en `_sage_const_1`). Si le fichier
est régénéré, réappliquer cet ajout localement.

Santé rapide :

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8000/           # 200
cd wt-integrate-impasse && node --disable-warning=ExperimentalWarning packages/orchestrator/src/cli.ts models deepseek
```

---

## 5. Commandes de travail

### Typecheck et tests

`pnpm vitest` n'est **pas** disponible dans ce dépôt. Utiliser le lanceur Node :

```bash
cd /home/devos/Projects/Seshat/wt-integrate-impasse
pnpm typecheck

# toute la suite
node --disable-warning=ExperimentalWarning --test "packages/*/test/**/*.test.ts"

# ciblé
node --disable-warning=ExperimentalWarning --test packages/orchestrator/test/campaign.test.ts
```

`pnpm check` complet : le seul échec de référence est LH7.1 (borne murale de 120 s sous charge) ;
il passe seul en ~94,5 s. Ne pas le confondre avec une régression.

Tests utiles au travail twin/impasse :

```bash
node --disable-warning=ExperimentalWarning --test \
  packages/graph/test/signature.test.ts \
  packages/graph/test/variants.test.ts \
  packages/graph/test/twin.test.ts \
  packages/graph/test/line.test.ts
node --disable-warning=ExperimentalWarning --test \
  packages/orchestrator/test/campaign.test.ts \
  packages/orchestrator/test/plateau.test.ts \
  packages/orchestrator/test/turn-guard.test.ts
```

### Lean réel

```bash
cd /home/devos/Projects/Seshat/seshat/lean/env/base
lake env lean /chemin/vers/Fichier.lean
```

Le fichier doit commencer par `import FormalConjectures.Util.ProblemImports` pour voir
`WrittenOnTheWallII.GraphConjecture58.conjecture58`. Un `sorry` produit un *warning*, pas une
erreur ; le certifieur, lui, refuse un `sorry`.

### Lancer une campagne (exemple exact, refute-4)

```bash
cd /home/devos/Projects/Seshat/wt-integrate-impasse
# ... exporter l'environnement du §4 ...
node --disable-warning=ExperimentalWarning packages/orchestrator/src/cli.ts campaign \
  /home/devos/Projects/Seshat/fc-bench/FormalConjectures/WrittenOnTheWallII/GraphConjecture58.lean \
  --max-usd 0.20 --turn-usd 0.10 \
  --model deepseek/deepseek-flash --host sandboxed --lit --yes --as Kyllian_de_Vos \
  --sketch /home/devos/Projects/Seshat/runs/conj58-counterexample-sketch.txt \
  --lines M1,M10,M6 \
  --settings /tmp/opencode/conj58-refute-4.json \
  --out /home/devos/Projects/Seshat/runs/conj58-refute-5
```

Le fichier de settings utilisé (remplace `--long`, qui ajoute M12) :

```json
{
  "triage": true,
  "informalFirst": { "passes": 1 },
  "frontier": { "show": true },
  "sorryBattery": {}
}
```

Points importants :

- **`--turn-usd`** : pour une campagne, la valeur par défaut est `plafond / 10` (observé) ; sans
  `--turn-usd`, un plafond de 0,20 $ donne des tours de 0,02 $, trop petits pour une session
  (~0,022 $). Toujours le fixer explicitement.
- **`--long`** ajoute **M12** (blueprints à partir d'une preuve informelle). M12 est à éviter tant
  que le sujet du twin n'est pas réglé (§9).
- **`--lines M1,M10,M6`** : M12 est absent ; l'esquisse `.txt` est un hint, pas un blueprint.
- Une esquisse **`.lean`** exige M12 (`--sketch FILE.lean` exige que la dernière déclaration énonce
  la statement signée, et le harness la transforme en premier blueprint). L'esquisse actuelle est
  `.txt`, donc pas de M12.
- Ne pas relancer dans un `--out` existant : renommer/déplacer l'ancien d'abord.
- Le superviseur reprend le run tout seul (`resume`) ; on peut suivre avec
  `harness campaign --watch DIR` sur un run déjà commencé.

### Lire un run

```bash
tail -40 runs/conj58-refute-4.log
sed -n '1,60p' runs/conj58-refute-4/RESULT.md
cat runs/conj58-refute-4/campaign/digest.md
```

---

## 6. Corrections déjà faites (commits sur la branche poussée)

Ordre approximatif, du plus ancien au plus récent :

| Commit | Contenu |
|---|---|
| (plusieurs) | IS7 durci : seul un `lean.search` complet prouvant l'absence (`hit(name) === false`) compte ; pas de recherche ⇒ jamais d'arrêt. |
| (plusieurs) | IS9 hors défaut, derrière `intake.fidelity` ; `fidelity.back` + `fidelity.review` (`faithful`/`restricts`/`differs`) + probe. |
| (plusieurs) | IS2 : un contrôle de contre-exemple sauté par la porte budget est enregistré `no_tool`, et la réfutation vérifiée reste acceptée. |
| (plusieurs) | Triage : `factNames` ne juge que les noms de déclarations ; `lookupFacts` par noms ; prompt générateur v4 (noms pleinement qualifiés). |
| (plusieurs) | `SMALL_BUDGET_USD` 1 $ → 0,10 $. |
| (plusieurs) | Boucles : `dryImpasseTurns` (2 tours d'impasse à 0,00 $), watchdog `maxFailures` (5), SIGTERM 143 = arrêt humain, démarrage levé = redémarrage raté, `MAX_USAGE_LIMIT_WAITS = 24`. |
| `877e924` | IS6 assoupli : part explicite gagnante ; sinon 0,25 porté à `MIN_PLATEAU_SHARE = 0,3`, et à `SMALL_PLATEAU_SHARE = 0,8` pour un plafond ≤ 2 $. |
| `9eb6439` | Contre-exemple : `compute.python` préféré à Sage via `prefer` ; avertissement Sage (`int(1) << v`). |
| `997703f` | Registre : IS6, correctif Sage, esquisse Lean. |
| `e53ba6c` | **Twin** : la négation inclut les variables de section du header (`¬ ∀ …`), le header reste. |
| `1e59f16` | Registre : correctif twin. |
| `6a9683e` | Variante : les binders de section viennent du header sous lequel la négation est lue. |
| `6c076b9` | Lien `negation_of` : `let Q := …; ¬Q ↔ ¬Q` seulement quand `from` est exactement cette négation (binders + type). |
| `1d244e2` | Test twin avec `variable (n : ℕ)`. |
| `ceb15a7` | **Campagne digest** : `waitsForTeam` ; une campagne `digest` n'est pas une équipe, donc sa boucle d'impasse sèche s'arrête au 2e tour. |

Détail du correctif **twin** (le plus important) :

- `packages/graph/src/signature.ts` : `sectionBinders`, `closedProp`/`paren`/`negationStatement`
  lisent les `variable` du header et les placent **dans** la négation :
  `: ¬ (∀ {α : Type*} [Fintype α] [DecidableEq α] [Nontrivial α] (G : SimpleGraph α), ∀ (hG : G.Connected), P)`.
- `packages/graph/src/links.ts` : le lien d'une paire exacte est
  `: let Q := (∀ …); ¬Q ↔ ¬Q` (écrire deux fois la proposition polymorphe en univers donne deux
  métavariables d'univers distinctes, et `Iff.rfl` échoue). Un lien `negation_of` dont le `from`
  n'est pas cette négation garde `F ↔ ¬ T`.
- `packages/graph/src/variants.ts` : `negationStatement(source.statement, header)`.
- `packages/graph/src/edge-check.ts` : `EQUIVALENCE_CLOSERS` commence par `exact Iff.rfl`.
- Vérifié en Lean réel : `theorem link : let Q := (...); ¬Q ↔ ¬Q := by exact Iff.rfl` compile, et
  `example : ¬ (type_of% @WrittenOnTheWallII.GraphConjecture58.conjecture58) := by exact link.mp twin`
  compile aussi. C'est exactement l'objectif de `redirectBench`.

---

## 7. Résultats des runs

| Run | Modèle / plafond | Dépensé | Résultat |
|---|---|---:|---|
| long-1 | deepseek-flash / 1,50 $ | 0,49 $ | infrastructure/préparation |
| long-2 | deepseek-flash / 1,00 $ | 0,10 $ | infrastructure/préparation |
| refute-1 | deepseek-flash / 1,00 $ | 0,4368 $ | aucune preuve |
| refute-2 | deepseek-flash / 0,56 $ | 0,0664 $ | contre-exemple informel trouvé ; check Sage cassé |
| refute-3 | deepseek-flash / 0,49 $ | 0,2956 $ | 6 tours, M12 a décomposé le twin malformé ; aucune preuve |
| refute-4 | deepseek-flash / 0,20 $ | 0,0845 $ | 26 tours, 25 impasses, aucune preuve ; bug digest trouvé |

**Refute-4 en détail** : le tour 1 a lancé la sonde (`probe`), M10 n'a pas fermé la cible
(« outside the ATP/SMT fragment: the name G.Connected »), la sonde n'a fait aucun progrès Lean, donc
la vague a été sautée. Les tours 2 à 25 ont répété la même décision en 6 ms, à 0,00 $, avec
`reason: impasse` et `breakpoint.kind: impasse` — exactement ce que `dryImpasseTurns` devait arrêter.
Cause : `endOf` sautait le garde-fou dès que `consortiumOf(events)` trouvait une config consortium ;
or toute campagne en enregistre une (même en mode `digest`). `waitsForTeam` lit maintenant
`runShape(config).human` et ne considère comme équipe qu'un run `consortium`. Le tour 26 a lancé
13 sessions (M6 arrêtant chaque session après 3 vérifications sans progrès), puis la fenêtre de
frontière a arrêté la campagne.

---

## 8. Le problème conj58

Fichier : `fc-bench/FormalConjectures/WrittenOnTheWallII/GraphConjecture58.lean`.
Header réel (extrait) :

```lean
variable {α : Type*} [Fintype α] [DecidableEq α] [Nontrivial α] (G : SimpleGraph α)

theorem conjecture58 (hG : G.Connected) :
    Nat.ceil (G.b / G.l_avg) ≤ G.largestInducedForestSize
```

(Le header complet et les définitions `b`, `l_avg`, `largestInducedForestSize` sont dans le fichier ;
`indepNum` et `largestInducedForestSize` sont définis via `sSup`, donc **non calculables** par
`decide`/`native_decide`.)

**Contre-exemple informel** (refute-2, à formaliser) :

- 31 sommets : `K_27` sur `{y, u_1, …, u_26}`, un 4-cycle `x_1 x_2 x_3 x_4 x_1`, et l'arête
  `y x_1` (pont).
- Valeurs : `b = 6`, `f = largestInducedForestSize = 5`, `Σ l = 37`, `l_avg = 37/31`,
  `⌈186/37⌉ = 6 > 5`. Donc la conjecture est fausse.
- Le programme de vérification (mêmes masques avec `int(1) << v`) donne `b=6, f=5, l_avg=37/31,
  ceil=6, target=false`. Sage préparse les littéraux entiers (`1` devient `_sage_const_1`) : utiliser
  `compute.python` (préféré depuis `9eb6439`) ou écrire `int(1) << v`.

**Pourquoi la formalisation Lean est difficile** :

- `largestInducedForestSize`, `b`, `indepNum` sont `sSup`-basés et non calculables : il faut des
  témoins (sous-graphes, ensembles indépendants) **et** des bornes supérieures sur tous les
  sous-ensembles induits, pas un simple `decide`.
- `Nat.ceil` sur `G.b / G.l_avg` demande de l'arithmétique rationnelle exacte (prouver
  `186/37 ≤ 6` et `6 < 186/37 + 1`, etc.).
- Les 31 sommets et les 27 arêtes doivent être instanciés explicitement (`Fin 31`, `SimpleGraph`
  construit par `fromEdgeSet` ou équivalent), puis les minorations/majorations prouvées.
- L'esquisse `/tmp/opencode/conj58-sketch/Counterexample58.lean` a 10 trous `sorry` ; c'est un plan,
  pas une preuve. Le harness refuse une esquisse Lean dont la dernière déclaration n'énonce pas la
  statement signée : l'esquisse actuelle est un `.txt` (hint).

---

## 9. Le twin et M12 : ce qu'il faut savoir

- Le twin correct est `¬ (∀ section, binders, P)` ; l'ancien était `∀ G, ¬ ∀ hG, P`, une statement
  plus forte que la négation, que tout graphe connexe réfute. M12 l'a décomposée en trous
  impossibles (« ∀ G, Connected G », « ∀ G, b G = 6 ») et a gaspillé ~0,25 $ de refute-3.
- Le lien de la paire exacte est un `let` (voir §6) ; `negation_of/proved` compose avec
  `exact L.mp X`, et `Q` se déplie définitionnellement.
- **M12 reste à éviter** pour l'instant : les liens `decomposes_into` impliquant le twin corrigé
  (statement explicitement fermée) ont encore des univers indépendants et peuvent produire des
  sous-buts sémantiquement faux. Ne pas relancer M12 sans avoir vérifié en Lean réel un blueprint
  complet du twin corrigé.
- Si M12 est réactivé, vérifier d'abord que le twin proposé est bien
  `¬ (∀ … )` et que chaque partie du blueprint est une proposition *prouvable* (pas
  `∀ G, Connected G`).

---

## 10. Défauts ouverts / hypothèses à vérifier

1. **Aucune preuve Lean de `¬ conjecture58`.** C'est le seul blocage réel. Le contre-exemple est
   crédible et vérifié par calcul, mais pas certifié.
2. **M6 est agressif** : « 3 checks in a row with the strategy …, and Lean got no further » arrête
   chaque session de deepseek-flash après 3 vérifications. Pour un petit plafond, c'est peut-être
   trop sévère ; mais ce n'est pas un bug de boucle. À examiner seulement si Kyllian l'approuve
   (option de ligne / paramètre), sans casser la règle anti-répétition.
3. **La sonde du tour 1 peut veto toute la campagne** : si la sonde ne fait aucun progrès Lean, la
   vague est sautée à chaque tour. Le garde-fou sec corrige la boucle, mais la campagne peut
   s'arrêter après 2 tours sans avoir essayé une session complète. Pour un nouveau run, envisager un
   « cold restart élargit » explicite (une seule fois) ou une ligne/option dédiée ; ne pas relâcher
   le garde-fou au point de réintroduire la boucle.
4. **`decomposes_into` et le twin** : voir §9.
5. **IS6 sur petits plafonds** : la part effective est 0,8 pour un plafond ≤ 2 $ ; pour 0,20 $,
   cela fait 0,16 $, au-dessus des 0,0845 $ dépensés par refute-4. IS6 n'a donc pas tiré ; c'est la
   fenêtre de frontière qui a arrêté. Vérifier que la nouvelle part ne transforme pas un petit run
   en « un seul essai puis arrêt ».
6. **Le mode `digest` et les impasses** : le correctif `waitsForTeam` est la bonne sémantique, mais
   vérifier les autres usages de `consortiumOf` comme proxy de « il y a un humain » (le registre
   `run.ts` utilise encore `config.consortium !== undefined` pour les décisions d'un tour ; c'est
   peut-être voulu, car le digest reçoit la question, mais à relire).

---

## 11. Prochaines étapes proposées

### Gratuit (aucune dépense)

1. Relire `plans/seshat-plan-ledger.md` (dernières entrées) et ce document.
2. Vérifier l'état de la branche et des tests :
   ```bash
   cd wt-integrate-impasse
   git log --oneline -8
   git status --short
   pnpm typecheck
   node --disable-warning=ExperimentalWarning --test packages/orchestrator/test/campaign.test.ts
   ```
3. Si Kyllian veut continuer la formalisation : prendre
   `/tmp/opencode/conj58-sketch/Counterexample58.lean`, remplacer les `sorry` un par un, et vérifier
   chaque étape avec `lake env lean`. Commencer par les faits calculatoires (cardinalités, arêtes,
   `b ≥ 6`, `f ≤ 5`, `Σ l = 37`) avant `Nat.ceil`.
4. Si un nouveau run est autorisé : d'abord décider quoi changer par rapport à refute-4 (sinon la
   sonde refera la même décision et le garde-fou arrêtera en 2 tours). Options : une seule session
   complète sans sonde, ou M6 plus permissif, ou un `--sketch` Lean une fois M12 vérifié.

### Avec accord et budget (restant ≈ 0,1167 $)

- Ne lancer qu'un run court (`--max-usd` ≤ 0,10, `--turn-usd` explicite), avec un changement
  d'approche justifié. Surveiller `dryImpasseTurns` (2) et la fenêtre de frontière.
- Après le run : lire `RESULT.md`, le digest, et vérifier qu'aucun statut n'a changé sans
  certification.

---

## 11 bis. Formalisation gratuite : le contre-exemple est prouvé (au niveau `Fin 31`)

Le 2026-12-07, les 10 trous de l'esquisse ont été remplis **sans aucun appel de modèle**. Le
fichier `plans/conj58-counterexample-formal.lean` compile avec Lean 4.27.0 + Mathlib, **sans
`sorry`** ; `#print axioms Conj58Sketch.not_conjecture58` ne montre que `propext`,
`Classical.choice` et `Quot.sound`.

Ce qui a changé par rapport à l'esquisse initiale :

- On n'a **pas** besoin de `largestInducedForestSize = 5` : pour réfuter, il suffit de
  `largestInducedForestSize ≤ 5` (borne supérieure, prouvée par le découpage clique/cycle), et de
  `b ≥ 6` (témoin biparti de 6 sommets). Les trous « forêt de 5 » et « borne supérieure de b » ont
  donc été supprimés, ce qui évite la preuve d'acyclicité du chemin (la partie la plus coûteuse).
- `b ≥ 6` vient d'un coloriage explicite du graphe induit sur `{1,0,27,28,29,30}` (deux couleurs),
  vérifié par `decide`.
- Les six valeurs locales `l(y)=2`, `l(u_i)=1`, `l(x_1)=3`, `l(x_2)=l(x_3)=l(x_4)=2` sont prouvées
  avec `maximumIndepSet_card_eq_indepNum` : un ensemble indépendant maximum explicite, et une
  borne supérieure par un argument de clique (ou par le fait que le voisinage est sans arête).
- `Σ l = 37`, `l_avg = 37/31`, puis
  `5 < b / l_avg` et `5 < Nat.ceil (b / l_avg)`, donc `¬ (Nat.ceil (b / l_avg) ≤ f)`.

**Ce qui reste pour le certifieur** : le but du banc est
`¬ (type_of% @WrittenOnTheWallII.GraphConjecture58.conjecture58)`, où `conjecture58` est
**polymorphe en univers** (`Type*`). Le fichier prouve la négation pour `Fin 31` (univers 0). Deux
voies :

1. **Transport par `ULift`** : définir `G' : SimpleGraph (ULift.{u,0} (Fin 31))` comme le lift de
   `G`, montrer que `Connected`, `b`, `l_avg`, `largestInducedForestSize` sont préservés par
   l'isomorphisme de graphes, puis appliquer la même inégalité. C'est mécanique mais demande des
   lemmes de transport pour les invariants définis par `sSup`/`Finset`.
2. **`type_of%`** : essayer directement
   `example : ¬ (type_of% @WrittenOnTheWallII.GraphConjecture58.conjecture58) := ...` en spécialisant
   l'hypothèse à `Fin 31`. Chez nous, l'élaboration de `type_of%` sur cette statement polymorphe
   atteint la limite de `whnf` (même à 1 000 000 de heartbeats) ; le banc le fait dans son propre
   environnement, donc c'est peut-être un réglage (`maxHeartbeats`, `synthInstance.maxHeartbeats`)
   ou une différence de version. À essayer avant d'écrire le transport `ULift`.

Fichiers :

- `plans/conj58-counterexample-formal.lean` (versionné) ;
- `/home/devos/Projects/Seshat/runs/conj58-counterexample-formal.lean` ;
- `/tmp/opencode/conj58-sketch/Counterexample58.lean`.

Coût : zéro (Lean local uniquement). Risque : aucun statut n'a changé ; le fichier est un
témoin formel à faire certifier, pas une affirmation `refuted`. Si le transport `ULift` est faux,
le pire est que la preuve ne s'applique pas au but polymorphe, jamais qu'un statut change à tort.

### Note sur les mécanismes de certificat (idée de Kyllian)

Le schéma « témoin + borne + `sSup` » utilisé ici n'est qu'un membre d'une famille. Les mécanismes
déjà disponibles, souvent dans des projets open source, incluent :

- Lean : `decide`/`native_decide` (`Lean.ofReduceBool`), `omega`, `norm_num`, `linarith`,
  `polyrith`, `aesop`, `smt`/`lean-smt`, `Plausible` ; `LeanCert` pour l'arithmétique d'intervalles
  vérifiée ; `#eval`/réflexion pour les calculs finis.
- Coq/Rocq : `vm_compute`, `native_compute`, `Proof by reflection`, `CoqInterval`, `Flocq`,
  `CompCert` (certification du compilateur).
- SMT/SAT : certificats `DRAT`/`LRAT` (`cake_lpr`, `drat-trim`), preuves `cvc5`/`Z3`, `smtcoq`.
- Isabelle : génération de code + `eval`, certificats SMT, `sledgehammer`.
- Calcul formel : `LeanCert`, `CoqInterval`, `MetiTarski` (inégalités), `CAD`.

Une bibliothèque de « certificats de calcul fini » pour Seshat pourrait donc se construire par
briques : énumération `Finset`, decision procedures, arithmétique exacte, certificats SMT/SAT,
intervalles, et un lemma de soundness par brique. Le schéma `sSup` est la brique « borne + témoin »
pour les définitions non calculables ; il ne remplace pas les autres, il les complète.

## 12. Journal des décisions clés

- **IS7** : un nom inconnu ne compte que si un `lean.search` complet prouve son absence ; sinon on
  ne conclut pas.
- **IS9** : hors défaut, `intake.fidelity` ; deux appels (`fidelity.back`, `fidelity.review`) plus
  une sonde.
- **IS2** : le check de contre-exemple sauté par la porte budget est `no_tool`, et la réfutation
  vérifiée reste acceptée.
- **Triage** : seuls les noms de déclarations comptent, pas les descriptions.
- **IS6** : part explicite gagnante ; sinon 0,3 (et 0,8 si plafond ≤ 2 $) ; la sonde compte dans
  `dryUsd`.
- **Sage** : préférer `compute.python` ; `int(1) << v`.
- **Twin** : négation de la statement entière, variables de section incluses ; lien `let`.
- **Campagne digest** : pas une équipe ; boucle sèche arrêtée au 2e tour.

---

## 13. Pièges connus

- `pnpm vitest` n'existe pas ici ; utiliser le lanceur Node.
- `--turn-usd` par défaut = plafond/10 pour une campagne.
- `--long` ajoute M12 ; ne pas l'utiliser tant que M12 n'est pas sûr.
- Une esquisse `.lean` exige M12 ; une esquisse `.txt` est un hint.
- Le serveur Kimina local exige `LEAN_SERVER_API_KEY` ; sans lui, 401 et le run s'arrête en 0,00 $
  avec `lean_unavailable`.
- `config/hosts/sandboxed.json` est gitignoré ; l'ajout `compute.python` est local.
- Ne pas éditer le journal ; ne pas changer un statut à la main.
- Le worktree `wt-integrate-impasse` est l'autorité ; le répertoire parent ne contient pas le code
  suivi par git.
- `pnpm check` peut échouer sur LH7.1 sous charge ; le relancer seul avant de conclure.

---

## 14. Fichiers de référence

| Sujet | Fichier |
|---|---|
| Boucle de campagne, garde-fous | `packages/orchestrator/src/campaign.ts` |
| Parts de plateau / IS6 | `packages/orchestrator/src/campaign-config.ts`, `packages/orchestrator/src/plateau.ts` |
| Porte budget, impasses | `packages/orchestrator/src/budget-gate.ts` |
| Tours, limites | `packages/orchestrator/src/turns.ts` |
| Axes horizon/human | `packages/orchestrator/src/run-shape.ts` |
| Twin, variantes, liens | `packages/graph/src/{twin,variants,links,signature,edge-check,compose}.ts` |
| Référence de négation | `packages/memory/src/reference.ts` |
| Validation / statuts | `packages/orchestrator/src/validate.ts` |
| Registre | `plans/seshat-plan-ledger.md` |
| Doc graphe | `documentation/graph.md` |
| Doc campagne | `documentation/campaign.md` |
| Doc humain | `documentation/human.md` |
| Conjecture | `fc-bench/FormalConjectures/WrittenOnTheWallII/GraphConjecture58.lean` |

---

## 15. Règle de passation

À chaque changement :

1. Modifier dans `wt-integrate-impasse`, jamais dans le parent.
2. `pnpm typecheck` + tests ciblés.
3. Commit avec un message qui dit *pourquoi* (pas seulement *quoi*).
4. `git push origin HEAD:claude/project-thread-h60gyw`.
5. Ajouter une entrée au registre (`plans/seshat-plan-ledger.md`) : date, commit, ce qui est
   couvert, ce qui reste, coût si erreur.
6. Si un run a été lancé : noter le montant, le résultat, et ce que le journal prouve.

Fin de la passation.
