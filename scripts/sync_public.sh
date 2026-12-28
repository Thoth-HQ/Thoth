#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
default_compose='-f deploy/docker-compose.yml'
csv=(decks.csv words.csv deck_words_natural.csv dict_entries.csv dict_forms.csv corpus_sentences.csv)
decks='slug,name,description,is_public,series,level,source_type,content_version'
words='lemma,syllables,variants,is_reflexive,ipa,pos,poses,article,plural,conjugations,senses,examples,collocations,derivatives,morphology,synonyms,audio_word_url'
entries='lemma,ipa,pos,article,en_meaning,entries'
corpus='nl,en,source,register,word_count,quality_score'
headers=("$decks" "$words" 'deck_slug,word_lemma,sort_order,section' "$entries" 'form,lemma' "$corpus")

# 词包中直接嵌入数据库 ID。摘要按 ID 排序，与数据库排序规则无关。
pack_identity="SELECT 'pack_identity=' || encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(jsonb_build_array(id,slug,content_version) ORDER BY id) FROM decks WHERE is_public AND owner_user_id IS NULL),
    (SELECT jsonb_agg(jsonb_build_array(id,lemma) ORDER BY id) FROM words)
)::text, 'UTF8')), 'hex')"
pack_identity=${pack_identity//$'\n'/ }

usage() {
    cat <<'HELP'
Usage:
  scripts/sync_public.sh --export DIR
  scripts/sync_public.sh --apply DIR
  scripts/sync_public.sh --sync-remote --host USER@HOST --remote-path /ABS/PATH [options]
  scripts/sync_public.sh --help

Remote options:
  --port PORT          SSH port (default 22)
  --compose-files STR  One or more "-f FILE" pairs (default "-f deploy/docker-compose.yml")
  --env-file PATH      Relative to the remote repository (default .env)
  --audio-dir PATH     Local audio source (default data/audio under the repository)
  --packs-dir PATH     Local public packs (default data/packs under the repository)
  --skip-backup        Omit the remote database backup
  --skip-audio         Omit audio transfer
  --skip-packs         Omit pack transfer

LOCAL_DATABASE_URL and TARGET_DATABASE_URL select direct psql connections.
Otherwise Compose paths are relative to the repository. Export uses LOCAL_COMPOSE_FILE
(default deploy/docker-compose.dev.yml). Apply uses TARGET_COMPOSE_FILES (as above).
Each side accepts LOCAL_ or TARGET_ prefixed ENV_FILE (.env), SERVICE (thoth-db)
and PROJECT_NAME (optional). The env file supplies POSTGRES_USER and POSTGRES_DB.
Apply replaces membership only for exported public decks. Audio and pack sync never
delete files. Transfer packs only when source and target deck and word IDs match.
HELP
}

die() { printf 'sync_public: %s\n' "$*" >&2; exit 1; }

# Compose 参数仅接受独立的 -f 路径对，不执行 shell 展开。
parse_compose() {
    [[ $1 != *$'\n'* && $1 != *$'\r'* ]] || die 'Invalid Compose arguments'
    read -r -a compose_files <<< "$1"
    local i
    (( ${#compose_files[@]} && ${#compose_files[@]} % 2 == 0 )) || die 'Expected -f FILE pairs'
    for ((i=0; i<${#compose_files[@]}; i+=2)); do
        [[ ${compose_files[i]} == -f && ${compose_files[i+1]} =~ ^[[:alnum:]_./][[:alnum:]_./-]*$ ]] ||
            die 'Invalid Compose file argument'
    done
}

read_setting() {
    awk -v key="$1" '
        $0 ~ "^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=" {
            sub(/^[^=]*=[[:space:]]*/, "")
            sub(/[[:space:]]+#.*$/, "")
            sub(/[[:space:]]+$/, "")
            if (/^".*"$/ || /^\047.*\047$/) $0 = substr($0, 2, length($0) - 2)
            value = $0
        }
        END { print value }
    ' < "$2"
}

run_sql() (
    local mode=$1 url env_file project service pg_user pg_db
    local -a compose input=("$1.sql")
    cd "$root"
    if [[ $mode == export ]]; then
        url=${LOCAL_DATABASE_URL:-}
        env_file=${LOCAL_ENV_FILE:-.env}
        project=${LOCAL_PROJECT_NAME:-}
        service=${LOCAL_SERVICE:-thoth-db}
        compose_files=(-f "${LOCAL_COMPOSE_FILE:-deploy/docker-compose.dev.yml}")
    else
        url=${TARGET_DATABASE_URL:-}
        env_file=${TARGET_ENV_FILE:-.env}
        project=${TARGET_PROJECT_NAME:-}
        service=${TARGET_SERVICE:-thoth-db}
        input+=("${csv[@]}")
        if [[ -z $url ]]; then parse_compose "${TARGET_COMPOSE_FILES:-$default_compose}"; fi
    fi
    if [[ -n $url ]]; then
        cd "$work"
        psql -X -w -q -v ON_ERROR_STOP=1 --dbname="$url" -f "$mode.sql"
        return
    fi

    [[ -f $env_file && -r $env_file ]] || die 'Missing or unreadable Compose env file'
    pg_user=$(read_setting POSTGRES_USER "$env_file")
    pg_db=$(read_setting POSTGRES_DB "$env_file")
    [[ -n $pg_user && -n $pg_db && $pg_db != *=* && $pg_db != *://* ]] ||
        die 'Expected POSTGRES_USER and POSTGRES_DB in the env file'
    [[ $service =~ ^[[:alnum:]_][[:alnum:]_.-]*$ ]] || die 'Invalid Compose service'
    compose=(docker compose --env-file "$env_file" "${compose_files[@]}")
    if [[ -n $project ]]; then compose+=(-p "$project"); fi

    # 导出流只包含 tar 数据，psql 诊断信息走 stderr。
    tar -C "$work" -cf - "${input[@]}" |
        "${compose[@]}" exec -T "$service" sh -ec '
            umask 077
            tmp=$(mktemp -d)
            trap '\''rm -rf -- "$tmp"'\'' EXIT
            cd "$tmp"
            tar -xf -
            mode=$1 user=$2 db=$3
            shift 3
            if [ "$mode" = export ]; then
                psql -X -w -q -v ON_ERROR_STOP=1 -U "$user" -d "$db" -f export.sql >&2
                tar -cf - "$@" pack_identity pack_decks.tsv pack_words.tsv
            else
                psql -X -w -q -v ON_ERROR_STOP=1 -U "$user" -d "$db" -f apply.sql
            fi
        ' sh "$mode" "$pg_user" "$pg_db" "${csv[@]}" |
        if [[ $mode == export ]]; then tar -C "$work" -xf -; else cat; fi
)

export_bundle() {
    cat > "$work/export.sql" <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
\copy ($pack_identity) TO 'pack_identity'
\copy (SELECT id, slug, content_version FROM decks WHERE is_public = TRUE AND owner_user_id IS NULL ORDER BY id) TO 'pack_decks.tsv' WITH (FORMAT csv, HEADER false)
\copy (SELECT id, lemma FROM words ORDER BY id) TO 'pack_words.tsv' WITH (FORMAT csv, HEADER false)
\copy (SELECT $decks FROM decks WHERE is_public = TRUE AND owner_user_id IS NULL ORDER BY slug) TO 'decks.csv' WITH (FORMAT csv, HEADER true)
\copy (SELECT $words FROM words WHERE source = 'curated' ORDER BY lemma) TO 'words.csv' WITH (FORMAT csv, HEADER true)
\copy (SELECT d.slug AS deck_slug, w.lemma AS word_lemma, dw.sort_order, dw.section FROM deck_words dw JOIN decks d ON d.id = dw.deck_id JOIN words w ON w.id = dw.word_id WHERE d.is_public = TRUE AND d.owner_user_id IS NULL ORDER BY d.slug, w.lemma) TO 'deck_words_natural.csv' WITH (FORMAT csv, HEADER true)
\copy (SELECT $entries FROM dict_entries ORDER BY lemma) TO 'dict_entries.csv' WITH (FORMAT csv, HEADER true)
\copy (SELECT form, lemma FROM dict_forms ORDER BY form, lemma) TO 'dict_forms.csv' WITH (FORMAT csv, HEADER true)
\copy (SELECT $corpus FROM corpus_sentences ORDER BY nl) TO 'corpus_sentences.csv' WITH (FORMAT csv, HEADER true)
COMMIT;
SQL
    run_sql export
    (cd "$work" && sha256sum "${csv[@]}" > manifest.sha256)
}

verify_bundle() (
    cd "$work"
    local i line
    while IFS= read -r line || [[ -n $line ]]; do
        [[ $line =~ ^[0-9a-f]{64}'  '[a-z_]+\.csv$ ]] || die 'Malformed SHA256 manifest'
    done < manifest.sha256
    [[ $(awk '{print $2}' manifest.sha256 | sort) == "$(printf '%s\n' "${csv[@]}" | sort)" ]] ||
        die 'Manifest must cover exactly the six public CSV files'
    sha256sum -c manifest.sha256
    for i in "${!csv[@]}"; do
        [[ $(head -n 1 "${csv[i]}") == "${headers[i]}" ]] || die "Invalid header in ${csv[i]}"
    done
)

apply_bundle() {
    # 校验和导入使用同一份私有副本。
    (cd -- "$1" && cp -- "${csv[@]}" manifest.sha256 "$work/")
    verify_bundle
    cat > "$work/apply.sql" <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL search_path = pg_catalog, public;
CREATE TEMP TABLE stg_decks ON COMMIT DROP AS SELECT $decks FROM decks WITH NO DATA;
CREATE TEMP TABLE stg_words ON COMMIT DROP AS SELECT $words FROM words WITH NO DATA;
CREATE TEMP TABLE stg_deck_words (deck_slug text, word_lemma text, sort_order integer, section text) ON COMMIT DROP;
CREATE TEMP TABLE stg_dict_entries ON COMMIT DROP AS SELECT $entries FROM dict_entries WITH NO DATA;
CREATE TEMP TABLE stg_dict_forms ON COMMIT DROP AS SELECT form, lemma FROM dict_forms WITH NO DATA;
CREATE TEMP TABLE stg_corpus ON COMMIT DROP AS SELECT $corpus FROM corpus_sentences WITH NO DATA;
\copy stg_decks FROM 'decks.csv' WITH (FORMAT csv, HEADER true)
\copy stg_words FROM 'words.csv' WITH (FORMAT csv, HEADER true)
\copy stg_deck_words FROM 'deck_words_natural.csv' WITH (FORMAT csv, HEADER true)
\copy stg_dict_entries FROM 'dict_entries.csv' WITH (FORMAT csv, HEADER true)
\copy stg_dict_forms FROM 'dict_forms.csv' WITH (FORMAT csv, HEADER true)
\copy stg_corpus FROM 'corpus_sentences.csv' WITH (FORMAT csv, HEADER true)

CREATE TEMP TABLE pre_words ON COMMIT DROP AS SELECT lemma, id FROM words;
CREATE TEMP TABLE pre_decks ON COMMIT DROP AS SELECT slug, id, content_version FROM decks;
CREATE TEMP TABLE pre_private_decks ON COMMIT DROP AS
SELECT * FROM decks
WHERE is_public = FALSE OR owner_user_id IS NOT NULL;
DO \$\$
BEGIN
    IF EXISTS (SELECT 1 FROM stg_decks WHERE is_public IS NOT TRUE) THEN
        RAISE EXCEPTION 'Bundle contains a non-public deck';
    END IF;
    IF EXISTS (SELECT 1 FROM stg_decks JOIN pre_private_decks USING (slug)) THEN
        RAISE EXCEPTION 'Public deck slug conflicts with a private deck';
    END IF;
END \$\$;

CREATE TEMP VIEW sync_counts (table_name, user_data, n) AS VALUES
    ('decks',              false, (SELECT count(*) FROM decks)),
    ('words',              false, (SELECT count(*) FROM words)),
    ('deck_words',         false, (SELECT count(*) FROM deck_words)),
    ('dict_entries',       false, (SELECT count(*) FROM dict_entries)),
    ('dict_forms',         false, (SELECT count(*) FROM dict_forms)),
    ('corpus_sentences',   false, (SELECT count(*) FROM corpus_sentences)),
    ('users',              true,  (SELECT count(*) FROM users)),
    ('user_deck_settings', true,  (SELECT count(*) FROM user_deck_settings)),
    ('user_progress',      true,  (SELECT count(*) FROM user_progress)),
    ('study_operations',   true,  (SELECT count(*) FROM study_operations)),
    ('review_logs',        true,  (SELECT count(*) FROM review_logs)),
    ('daily_checkins',     true,  (SELECT count(*) FROM daily_checkins)),
    ('user_preferences',   true,  (SELECT count(*) FROM user_preferences)),
    ('user_word_notes',    true,  (SELECT count(*) FROM user_word_notes)),
    ('studio_media_items', false, (SELECT count(*) FROM studio_media_items)),
    ('user_studio_progress', true, (SELECT count(*) FROM user_studio_progress)),
    ('user_favorite_examples', true, (SELECT count(*) FROM user_favorite_examples)),
    ('capture_daily_usage',true,  (SELECT count(*) FROM capture_daily_usage)),
    ('sprint_sessions',    true,  (SELECT count(*) FROM sprint_sessions));
CREATE TEMP TABLE pre_counts ON COMMIT DROP AS SELECT * FROM sync_counts;

INSERT INTO decks ($decks) SELECT * FROM stg_decks
ON CONFLICT (slug) DO UPDATE SET
    name = EXCLUDED.name, description = EXCLUDED.description, is_public = EXCLUDED.is_public,
    series = EXCLUDED.series, level = EXCLUDED.level, source_type = EXCLUDED.source_type,
    content_version = greatest(decks.content_version, EXCLUDED.content_version)
WHERE decks.owner_user_id IS NULL AND decks.is_public = TRUE;

CREATE TEMP TABLE updated_words ON COMMIT DROP AS
WITH changed AS (
INSERT INTO words ($words) SELECT * FROM stg_words
ON CONFLICT (lemma) DO UPDATE SET
    source = 'curated', syllables = EXCLUDED.syllables, variants = EXCLUDED.variants, is_reflexive = EXCLUDED.is_reflexive,
    ipa = EXCLUDED.ipa, pos = EXCLUDED.pos, poses = EXCLUDED.poses, article = EXCLUDED.article,
    plural = EXCLUDED.plural, conjugations = EXCLUDED.conjugations, senses = EXCLUDED.senses,
    examples = EXCLUDED.examples, collocations = EXCLUDED.collocations, derivatives = EXCLUDED.derivatives,
    morphology = EXCLUDED.morphology, synonyms = EXCLUDED.synonyms, audio_word_url = EXCLUDED.audio_word_url
WHERE words.source IS DISTINCT FROM 'curated' OR (words.${words//,/,words.}) IS DISTINCT FROM (EXCLUDED.${words//,/,EXCLUDED.})
RETURNING id
)
SELECT id FROM changed JOIN pre_words USING (id);

-- 缺失源键时由非空约束中止事务，防止关联被静默丢弃。
CREATE TEMP TABLE synced_links (
    deck_id bigint, word_id bigint, sort_order integer NOT NULL, section text NOT NULL,
    PRIMARY KEY (deck_id, word_id)
) ON COMMIT DROP;
INSERT INTO synced_links
SELECT d.id, w.id, s.sort_order, s.section FROM stg_deck_words s
LEFT JOIN stg_decks sd ON sd.slug = s.deck_slug
LEFT JOIN stg_words sw ON sw.lemma = s.word_lemma
LEFT JOIN decks d ON d.slug = sd.slug AND d.is_public = TRUE AND d.owner_user_id IS NULL
LEFT JOIN words w ON w.lemma = sw.lemma;

CREATE TEMP TABLE membership_changed_decks (deck_id bigint) ON COMMIT DROP;
WITH removed AS (
    DELETE FROM deck_words dw
    USING decks d, stg_decks s
    WHERE dw.deck_id = d.id AND d.slug = s.slug
      AND d.is_public = TRUE AND d.owner_user_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM synced_links l WHERE l.deck_id = dw.deck_id AND l.word_id = dw.word_id)
    RETURNING dw.deck_id
)
INSERT INTO membership_changed_decks (deck_id) SELECT deck_id FROM removed;
WITH upserted AS (
    INSERT INTO deck_words (deck_id, word_id, sort_order, section) SELECT * FROM synced_links
    ON CONFLICT (deck_id, word_id) DO UPDATE SET sort_order = EXCLUDED.sort_order, section = EXCLUDED.section
    WHERE (deck_words.sort_order, deck_words.section) IS DISTINCT FROM (EXCLUDED.sort_order, EXCLUDED.section)
    RETURNING deck_id
)
INSERT INTO membership_changed_decks (deck_id) SELECT deck_id FROM upserted;

-- 每本受影响的词书只递增一次，保留源端已发布的更高版本。
CREATE TEMP TABLE affected_decks ON COMMIT DROP AS
SELECT DISTINCT dw.deck_id FROM deck_words dw JOIN updated_words w ON w.id = dw.word_id
UNION
SELECT DISTINCT deck_id FROM membership_changed_decks;
UPDATE decks d SET content_version = greatest(d.content_version, p.content_version + 1)
FROM affected_decks a JOIN pre_decks p ON p.id = a.deck_id
WHERE d.id = a.deck_id;
UPDATE pre_private_decks p SET content_version = p.content_version + 1
FROM affected_decks a WHERE p.id = a.deck_id;

INSERT INTO dict_entries ($entries) SELECT * FROM stg_dict_entries
ON CONFLICT (lemma) DO UPDATE SET
    ipa = EXCLUDED.ipa, pos = EXCLUDED.pos, article = EXCLUDED.article,
    en_meaning = EXCLUDED.en_meaning, entries = EXCLUDED.entries
WHERE dict_entries.* IS DISTINCT FROM EXCLUDED.*;
INSERT INTO dict_forms (form, lemma) SELECT * FROM stg_dict_forms
ON CONFLICT (form, lemma) DO NOTHING;

INSERT INTO corpus_sentences ($corpus) SELECT * FROM stg_corpus
ON CONFLICT (nl) DO UPDATE SET
    en = EXCLUDED.en, source = EXCLUDED.source, register = EXCLUDED.register,
    word_count = EXCLUDED.word_count, quality_score = EXCLUDED.quality_score
WHERE (corpus_sentences.en, corpus_sentences.source, corpus_sentences.register,
       corpus_sentences.word_count, corpus_sentences.quality_score)
    IS DISTINCT FROM (EXCLUDED.en, EXCLUDED.source, EXCLUDED.register, EXCLUDED.word_count, EXCLUDED.quality_score);
SQL
    cat >> "$work/apply.sql" <<'SQL'
CREATE TEMP TABLE post_counts ON COMMIT DROP AS SELECT * FROM sync_counts;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pre_words p WHERE NOT EXISTS
               (SELECT 1 FROM words w WHERE w.lemma = p.lemma AND w.id = p.id)) THEN
        RAISE EXCEPTION 'Existing word ID changed or disappeared';
    END IF;
    IF EXISTS (SELECT 1 FROM pre_decks p WHERE NOT EXISTS
               (SELECT 1 FROM decks d WHERE d.slug = p.slug AND d.id = p.id)) THEN
        RAISE EXCEPTION 'Existing deck ID changed or disappeared';
    END IF;
    IF (SELECT count(*) FROM pre_private_decks) <>
       (SELECT count(*) FROM decks WHERE is_public = FALSE OR owner_user_id IS NOT NULL)
       OR EXISTS (
           SELECT * FROM pre_private_decks
           EXCEPT
           SELECT * FROM decks
           WHERE is_public = FALSE OR owner_user_id IS NOT NULL
       ) THEN
        RAISE EXCEPTION 'Private deck changed, appeared or disappeared';
    END IF;
    IF EXISTS (SELECT 1 FROM pre_counts p JOIN post_counts q USING (table_name)
               WHERE p.user_data AND p.n <> q.n) THEN
        RAISE EXCEPTION 'User table row count changed';
    END IF;
END $$;
SELECT table_name, p.n AS before, q.n AS after
FROM pre_counts p JOIN post_counts q USING (table_name)
ORDER BY p.user_data, table_name;
COMMIT;
SQL
    printf '\\copy (%s) TO STDOUT\n' "$pack_identity" >> "$work/apply.sql"
    run_sql apply
}

remote_tmp=
cleanup() {
    rm -rf -- "$work"
    if [[ -n $remote_tmp ]]; then
        "${ssh_cmd[@]}" "rm -rf -- '$remote_tmp'" || printf 'Remote cleanup failed\n' >&2
    fi
}

sync_remote() {
    local host= remote_path= port=22 files=$default_compose env_file=.env audio_dir="$root/data/audio"
    local packs_dir="$root/data/packs" backup=true audio=true packs=true tmp
    while (( $# )); do
        case $1 in
            --skip-backup) backup=false; shift; continue ;;
            --skip-audio) audio=false; shift; continue ;;
            --skip-packs) packs=false; shift; continue ;;
            --host|--remote-path|--port|--compose-files|--env-file|--audio-dir|--packs-dir)
                [[ -n ${2:-} ]] || die "Missing value for $1" ;;
            *) die "Unknown option: $1" ;;
        esac
        case $1 in
            --host) host=$2 ;;
            --remote-path) remote_path=$2 ;;
            --port) port=$2 ;;
            --compose-files) files=$2 ;;
            --env-file) env_file=$2 ;;
            --audio-dir) audio_dir=$2 ;;
            --packs-dir) packs_dir=$2 ;;
        esac
        shift 2
    done
    [[ $host =~ ^[[:alnum:]_][[:alnum:]_.-]*@[[:alnum:]_][[:alnum:]_.-]*$ ]] || die 'Expected --host USER@HOST'
    [[ $remote_path =~ ^/[[:alnum:]_./-]+$ && /$remote_path/ != */../* ]] || die 'Expected an absolute --remote-path'
    [[ $env_file =~ ^[[:alnum:]_.][[:alnum:]_./-]*$ && /$env_file/ != */../* ]] || die 'Expected a relative --env-file'
    [[ $port =~ ^[0-9]{1,5}$ ]] && (( 10#$port >= 1 && 10#$port <= 65535 )) || die 'Invalid SSH port'
    parse_compose "$files"
    if "$audio"; then [[ -d $audio_dir ]] || die 'Missing audio directory'; fi

    ssh_cmd=(ssh -o BatchMode=yes -p "$port" "$host")
    local transport="ssh -p $port -o BatchMode=yes"
    export_bundle
    if "$backup"; then
        # backup.sh 仅接受一个基础 Compose 文件。
        "${ssh_cmd[@]}" "cd '$remote_path' && ENV_FILE='$env_file' COMPOSE_FILE='${compose_files[1]}' '$remote_path/deploy/backup.sh'"
    fi
    if "$audio"; then
        rsync -avz -e "$transport" -- "$audio_dir/" "$host:$remote_path/data/audio/"
    fi
    tmp=$("${ssh_cmd[@]}" 'mktemp -d /tmp/thoth-sync.XXXXXXXXXX')
    [[ $tmp =~ ^/tmp/thoth-sync\.[[:alnum:]]{10}$ ]] || die 'Unexpected remote temporary path'
    remote_tmp=$tmp
    (cd "$work" && rsync -avz -e "$transport" -- "${csv[@]}" manifest.sha256 "$host:$remote_tmp/")
    "${ssh_cmd[@]}" "cd '$remote_path' && TARGET_COMPOSE_FILES='$files' TARGET_ENV_FILE='$env_file' bash '$remote_path/scripts/sync_public.sh' --apply '$remote_tmp'" |
        tee "$work/apply.log"

    if "$packs" && [[ -d $packs_dir ]] && compgen -G "$packs_dir/*" >/dev/null; then
        local source_identity expected_hex
        source_identity=$(<"$work/pack_identity")
        if [[ ! $source_identity =~ ^pack_identity=[0-9a-f]{64}$ ]] || ! grep -Fxq -- "$source_identity" "$work/apply.log"; then
            printf '%s\n' 'WARNING: Public deck/word IDs or deck versions differ or could not be verified. Skipping pack transfer. Rebuild packs against the target database with scripts/build_packs.py.' >&2
            return
        fi
        if ! command -v python3 >/dev/null 2>&1; then
            printf '%s\n' 'WARNING: python3 is required to verify pack contents before transfer. Skipping pack transfer. Rebuild packs against the target database with scripts/build_packs.py.' >&2
            return
        fi
        expected_hex=${source_identity#pack_identity=}
        if ! python3 - "$packs_dir" "$expected_hex" "$work/pack_decks.tsv" "$work/pack_words.tsv" "$work/verified_packs.list" <<'PY'
import csv
import hashlib
import json
import os
import re
import sys

packs_dir, expected_identity, decks_path, words_path, out_list = sys.argv[1:6]
manifest_path = os.path.join(packs_dir, "manifest.json")
if os.path.islink(manifest_path) or not os.path.isfile(manifest_path):
    sys.exit("missing manifest.json")
with open(manifest_path, "rb") as f:
    manifest = json.load(f)
if not isinstance(manifest, dict) or manifest.get("pack_identity") != expected_identity:
    sys.exit("pack_identity mismatch")
with open(decks_path, newline="", encoding="utf-8") as f:
    expected_decks = [(int(r[0]), r[1], int(r[2])) for r in csv.reader(f) if r]
with open(words_path, newline="", encoding="utf-8") as f:
    words_by_id = {int(r[0]): r[1] for r in csv.reader(f) if r}
entries = manifest.get("packs")
if not isinstance(entries, list):
    sys.exit("invalid manifest packs list")
seen_decks = []
verified_files = ["manifest.json"]
real_root = os.path.realpath(packs_dir)
for entry in entries:
    if not isinstance(entry, dict):
        sys.exit("invalid manifest pack entry")
    deck_id = entry.get("deck_id")
    slug = entry.get("slug")
    ver = entry.get("content_version")
    word_count = entry.get("word_count")
    size = entry.get("bytes")
    digest = entry.get("sha256")
    rel = entry.get("path")
    if (
        type(deck_id) is not int or type(ver) is not int or type(word_count) is not int
        or type(size) is not int or not isinstance(slug, str) or not isinstance(digest, str)
        or not isinstance(rel, str) or not re.fullmatch(r"[a-z0-9-]+\.v[0-9]+\.json", rel)
        or rel != f"{slug}.v{ver}.json"
    ):
        sys.exit("invalid pack metadata")
    fpath = os.path.join(packs_dir, rel)
    if os.path.islink(fpath) or not os.path.isfile(fpath) or os.path.realpath(fpath) != os.path.join(real_root, rel):
        sys.exit(f"unsafe or missing pack file: {rel}")
    with open(fpath, "rb") as pf:
        data = pf.read()
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        sys.exit(f"checksum or size mismatch: {rel}")
    pack = json.loads(data)
    if (
        not isinstance(pack, dict)
        or pack.get("schema_version") != 1
        or pack.get("deck_id") != deck_id
        or pack.get("slug") != slug
        or pack.get("content_version") != ver
    ):
        sys.exit(f"pack header mismatch: {rel}")
    word_ids = pack.get("word_ids")
    words = pack.get("words")
    if not isinstance(word_ids, list) or not isinstance(words, list) or len(word_ids) != word_count or len(words) != word_count:
        sys.exit(f"word count mismatch: {rel}")
    if word_ids != [w.get("id") if isinstance(w, dict) else None for w in words]:
        sys.exit(f"word_ids mismatch: {rel}")
    for w in words:
        if not isinstance(w, dict) or type(w.get("id")) is not int or words_by_id.get(w["id"]) != w.get("lemma"):
            sys.exit(f"word lemma mapping mismatch: {rel}")
    seen_decks.append((deck_id, slug, ver))
    verified_files.append(rel)
if sorted(seen_decks) != sorted(expected_decks):
    sys.exit("manifest deck coverage mismatch")
with open(out_list, "w", encoding="utf-8") as lf:
    for item in verified_files:
        lf.write(item + "\n")
PY
        then
            printf '%s\n' 'WARNING: Static packs failed verification against the synced database. Skipping pack transfer. Rebuild packs with scripts/build_packs.py.' >&2
            return
        fi
        rsync -avz --files-from="$work/verified_packs.list" -e "$transport" -- "$packs_dir/" "$host:$remote_path/data/packs/"
    fi
}

case ${1:-} in
    --help|-h) usage; exit 0 ;;
    --export|--apply) [[ $# == 2 && -n ${2:-} ]] || die "Expected $1 DIR" ;;
    --sync-remote) ;;
    *) usage >&2; exit 1 ;;
esac
work=$(mktemp -d)
work=$(cd "$work" && pwd)
trap cleanup EXIT
case $1 in
    --export)
        export_bundle
        mkdir -p -- "$2"
        for file in "${csv[@]}" manifest.sha256; do mv -f -- "$work/$file" "$2/"; done ;;
    --apply) apply_bundle "$2" ;;
    --sync-remote) shift; sync_remote "$@" ;;
esac
