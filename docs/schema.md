# Database schema

Made by `just db schema` from the schema in the code (pipeline/schema_doc.py);
don't edit by hand. Solid lines are foreign keys; dotted ones are ids the
code joins on without a constraint. `ballot` is a view over `vote` and
`roster_member`. Page text lives in a separate file, data/text.sqlite.

```mermaid
erDiagram
  organisation {
    integer id PK
    text slug
    text name_fi
    text name_sv
    text kind
    text platform
    text base_url
    text genitive_fi
  }
  body {
    integer id PK
    integer organisation_id FK
    text name_fi
    text name_sv
    text kind
  }
  meeting {
    integer id PK
    integer body_id FK
    text held_on
    text source_url
    text listed_status
    text collected_status
    text collected_at
  }
  document {
    integer id PK
    integer meeting_id FK
    text kind
    text source_url
    text title
    text section_no
    text content_type
    text filename
    text r2_key
    text sha256
    text fetched_at
    text extracted_at
    integer bytes
  }
  missing_file {
    integer id PK
    integer meeting_id FK
    text kind
    text source_url
    text title
    integer http_status
    text first_seen
    text last_seen
    text gave_up_at
  }
  agenda_item {
    integer id PK
    integer meeting_id FK
    text section_no
    text title
    text text
    blob text_z
    integer document_id FK
    text source
    integer minutes_document_id FK
    integer minutes_page
    integer vote_candidate
    text vote_terms
    text vote_attachment_ids
    text updated_at
  }
  extraction {
    integer document_id PK
    text status
    text method
    integer pages
    integer chars
    text error
    text extracted_at
  }
  attachment_text {
    integer document_id PK
    blob pages_z
  }
  vote {
    integer id PK
    integer agenda_item_id FK
    integer seq
    text question
    text yes_means
    text no_means
    integer stated_yes
    integer stated_no
    integer stated_blank
    integer stated_absent
    integer stated_total
    text status
    text problems
    text extracted_by
    text source_url
    integer source_page
    text source_quote
    text external_id
    text created_at
    text updated_at
    integer roster_id FK
    blob choices
    text uuid
  }
  vote_extraction {
    integer agenda_item_id PK
    text status
    integer votes
    text input_sha256
    text input_document_ids
    integer input_chars
    text backend
    text model
    text prompt_version
    text cache_key
    integer from_cache
    text error
    text extracted_at
  }
  roster {
    integer id PK
    integer body_id FK
    text key
    integer size
  }
  roster_member {
    integer roster_id PK
    integer position PK
    text name
    text party
    text person_external_id
    integer person_id FK
    text match
  }
  ballot {
    integer vote_id FK
    integer position
    text name
    text party
    text person_external_id
    integer person_id FK
    text match
    any choice
  }
  person {
    integer id PK
    text uuid
    text slug
    text given_names
    text calling_name
    text family_name
    text display_name
    text sort_key
    text birth_date
    text birth_place
    text home_municipality
    text profession
    text source
    text created_at
    text updated_at
  }
  person_name {
    integer person_id PK
    text name_key PK
    text name
    text kind
  }
  person_identifier {
    integer person_id FK
    text scheme PK
    text value PK
  }
  person_link {
    integer id PK
    integer person_id FK
    text kind
    text url
    text label
    text source
    text checked_on
  }
  party {
    integer id PK
    text slug
    text name_fi
    text name_sv
    text name_en
    text abbreviation_fi
    text abbreviation_sv
    text kind
  }
  party_membership {
    integer id PK
    integer person_id FK
    integer party_id FK
    text group_name
    text group_name_sv
    text group_name_en
    text starts_on
    text ends_on
    text source
  }
  current_party {
    integer person_id FK
    integer party_id FK
  }
  membership {
    integer id PK
    integer person_id FK
    integer organisation_id FK
    text organisation_kind
    text organisation_fi
    text organisation_sv
    text body_fi
    text body_sv
    text role
    text title
    text constituency_fi
    text constituency_sv
    integer party_id FK
    text starts_on
    text ends_on
    text source
  }
  election_result {
    text organisation PK
    text held_on PK
    text party PK
    text party_slug
    text name_fi
    text name_sv
    text name_en
    integer seats
    integer votes
    text source
  }
  run_log {
    integer id PK
    text started_at
    text finished_at
    text source
    integer fetched
    integer parsed
    integer failed
    text error
  }
  llm_cache {
    text key PK
    text backend
    text prompt_version
    text prompt_sha256
    text response
    real duration_s
    text created_at
  }
  organisation ||--o{ body : "organisation_id"
  body ||--o{ meeting : "body_id"
  meeting ||--o{ document : "meeting_id"
  meeting ||--o{ missing_file : "meeting_id"
  meeting ||--o{ agenda_item : "meeting_id"
  document ||--o{ agenda_item : "document_id"
  document ||--o{ agenda_item : "minutes_document_id"
  document ||--o{ extraction : "document_id"
  document ||--o{ attachment_text : "document_id"
  agenda_item ||--o{ vote : "agenda_item_id"
  roster ||--o{ vote : "roster_id"
  agenda_item ||--o{ vote_extraction : "agenda_item_id"
  body ||--o{ roster : "body_id"
  roster ||--o{ roster_member : "roster_id"
  person ||..o{ roster_member : "person_id"
  vote ||..o{ ballot : "vote_id"
  person ||..o{ ballot : "person_id"
  person ||--o{ person_name : "person_id"
  person ||--o{ person_identifier : "person_id"
  person ||--o{ person_link : "person_id"
  person ||--o{ party_membership : "person_id"
  party ||--o{ party_membership : "party_id"
  person ||..o{ current_party : "person_id"
  party ||..o{ current_party : "party_id"
  person ||--o{ membership : "person_id"
  organisation ||--o{ membership : "organisation_id"
  party ||--o{ membership : "party_id"
```

## Meetings and documents

### organisation

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| slug | text |  |
| name_fi | text |  |
| name_sv | text |  |
| kind | text |  |
| platform | text |  |
| base_url | text |  |
| genitive_fi | text |  |

### body

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| organisation_id | integer | → organisation |
| name_fi | text |  |
| name_sv | text |  |
| kind | text |  |

### meeting

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| body_id | integer | → body |
| held_on | text |  |
| source_url | text |  |
| listed_status | text | 'minutes' \| 'minutes_unchecked' \| 'agenda' as listed on the site |
| collected_status | text | listed_status at the last complete collection; NULL = never completed |
| collected_at | text |  |

### document

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| meeting_id | integer | → meeting |
| kind | text | 'agenda' \| 'minutes' \| 'attachment' \| 'item' \| 'meeting_page' \| 'vote_data' |
| source_url | text |  |
| title | text |  |
| section_no | text |  |
| content_type | text |  |
| filename | text |  |
| r2_key | text |  |
| sha256 | text |  |
| fetched_at | text |  |
| extracted_at | text |  |
| bytes | integer | the file's size; NULL = not known yet (doc_sizes.py) |

### missing_file

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| meeting_id | integer | → meeting |
| kind | text |  |
| source_url | text |  |
| title | text |  |
| http_status | integer |  |
| first_seen | text |  |
| last_seen | text |  |
| gave_up_at | text |  |

## Agenda items and votes

### agenda_item

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| meeting_id | integer | → meeting |
| section_no | text |  |
| title | text |  |
| text | text | The item's text is text_z, zlib-compressed UTF-8 (pipeline/item_text.py); text is '' once it has been compressed, and is kept only so that files written before text_z still open. |
| text_z | blob |  |
| document_id | integer | → document · where the text came from: the item page, or the whole-minutes PDF |
| source | text | 'item_page' \| 'minutes_pdf' \| 'api' |
| minutes_document_id | integer | → document · first page of the item in the whole-minutes PDF, when found |
| minutes_page | integer |  |
| vote_candidate | integer | vote filter: 1 = send to the LLM in step 3, 0 = no sign of a vote |
| vote_terms | text | JSON list of matched terms |
| vote_attachment_ids | text | JSON list of attachment document ids that matched |
| updated_at | text |  |

### extraction

| column | type | note |
|---|---|---|
| document_id (PK) | integer | → document |
| status | text | 'ok' \| 'empty' \| 'needs_ocr' \| 'unsupported' \| 'error' |
| method | text |  |
| pages | integer |  |
| chars | integer |  |
| error | text |  |
| extracted_at | text |  |

### attachment_text

| column | type | note |
|---|---|---|
| document_id (PK) | integer | → document |
| pages_z | blob |  |

### vote

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| agenda_item_id | integer | → agenda_item |
| seq | integer | order within the item (Eduskunta: vote number in the session) |
| question | text |  |
| yes_means | text | the proposal a 'yes' supports, when stated |
| no_means | text |  |
| stated_yes | integer | counts as stated in the source; NULL = not stated |
| stated_no | integer |  |
| stated_blank | integer |  |
| stated_absent | integer |  |
| stated_total | integer |  |
| status | text | 'valid' \| 'needs_review' \| 'rejected' |
| problems | text | JSON list of failed checks; NULL or '[]' = none |
| extracted_by | text | 'source' (structured data), 'local' \| 'frontier' \| 'human', or a backend name |
| source_url | text | the vote's own page, when the source has one |
| source_page | integer |  |
| source_quote | text |  |
| external_id | text | source's id, e.g. 'eduskunta:50001'; NULL for councils |
| created_at | text |  |
| updated_at | text |  |
| roster_id | integer | → roster · Named ballots, packed (pipeline/rosters.py): who voted, and each voter's choice in roster order, 2 bits each. Read them through the ballot view. NULL = no named ballots. |
| choices | blob |  |
| uuid | text | The vote's public id, its address on the site (pipeline/votes.py, vote_uuid); set once and never changed. Unique (index vote_uuid). |

### vote_extraction

| column | type | note |
|---|---|---|
| agenda_item_id (PK) | integer | → agenda_item |
| status | text | 'ok' \| 'needs_review' \| 'no_votes' \| 'invalid_output' \| 'error' |
| votes | integer |  |
| input_sha256 | text |  |
| input_document_ids | text | JSON list: the item's document, then attachments |
| input_chars | integer | after cutting, summed over prompts |
| backend | text |  |
| model | text |  |
| prompt_version | text |  |
| cache_key | text | one key, or a JSON list when split |
| from_cache | integer |  |
| error | text |  |
| extracted_at | text |  |

### roster

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| body_id | integer | → body |
| key | text | rosters.roster_key of the members |
| size | integer | number of members |

### roster_member

| column | type | note |
|---|---|---|
| roster_id (PK) | integer | → roster |
| position (PK) | integer | 0, 1, 2, ...: the voter's 2 bits in vote.choices |
| name | text | as printed in the source |
| party | text | abbreviation as printed (Eduskunta: 'kok', 'sd', ...) |
| person_external_id | text | Eduskunta henkilönumero; NULL for councils |
| person_id | integer | → person · person.id, filled by pipeline/people.py |
| match | text | how person_id was found: 'identifier' (source's person id), 'exact' or 'alias' (name), 'family' (family name alone, unique in the body), 'roster' (vote extraction picked it from the body's reference roster), 'new' (no match: a person was created); NULL = not linked yet |

### ballot (view)

| column | type | note |
|---|---|---|
| vote_id | integer | → vote |
| position | integer |  |
| name | text |  |
| party | text |  |
| person_external_id | text |  |
| person_id | integer | → person |
| match | text |  |
| choice | any |  |

## People and parties

### person

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| uuid | text |  |
| slug | text |  |
| given_names | text | all given names in official order, when known |
| calling_name | text | the one in use, when known |
| family_name | text |  |
| display_name | text | calling name and family name: 'Petteri Orpo' |
| sort_key | text | folded 'family given', for ordering |
| birth_date | text | YYYY-MM-DD |
| birth_place | text |  |
| home_municipality | text |  |
| profession | text |  |
| source | text | 'eduskunta' (official roster) \| 'ballot' (names in minutes only) \| 'manual' |
| created_at | text |  |
| updated_at | text |  |

### person_name

| column | type | note |
|---|---|---|
| person_id (PK) | integer | → person |
| name_key (PK) | text | folded, see people.name_key() |
| name | text | as written |
| kind | text | 'official' (all given names), 'calling', 'given' (one of the given names), 'written' (as a source printed it), 'manual' |

### person_identifier

| column | type | note |
|---|---|---|
| person_id | integer | → person |
| scheme (PK) | text | 'eduskunta' (henkilönumero), 'wikidata', 'ballot:<organisation slug>' (a name in that organisation's minutes, folded) |
| value (PK) | text |  |

### person_link

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| person_id | integer | → person |
| kind | text | 'email' \| 'phone' \| 'website' \| 'official' (profile on the body's site) \| 'social' \| 'wikipedia' |
| url | text |  |
| label | text |  |
| source | text | 'eduskunta' \| 'manual' |
| checked_on | text | YYYY-MM-DD the link was last seen at its source |

### party

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| slug | text | 'kok', 'sd', ... (pipeline/config/parties.yaml) |
| name_fi | text |  |
| name_sv | text |  |
| name_en | text |  |
| abbreviation_fi | text |  |
| abbreviation_sv | text |  |
| kind | text | 'party', or 'local': a municipal local list (valitsijayhdistys, yhteislista) from the election file, slug '<municipality>-<list>' |

### party_membership

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| person_id | integer | → person |
| party_id | integer | → party |
| group_name | text | parliamentary group as named in Finnish, for Eduskunta |
| group_name_sv | text | ... in Swedish |
| group_name_en | text | ... in English |
| starts_on | text | YYYY-MM-DD; NULL = not known |
| ends_on | text | NULL = current |
| source | text | 'eduskunta' \| 'ballots' \| 'manual' |

### current_party (view)

| column | type | note |
|---|---|---|
| person_id | integer | → person |
| party_id | integer | → party |

### membership

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| person_id | integer | → person |
| organisation_id | integer | → organisation |
| organisation_kind | text | 'parliament' \| 'county' \| 'municipality' \| 'government' \| 'other' |
| organisation_fi | text |  |
| organisation_sv | text |  |
| body_fi | text |  |
| body_sv | text |  |
| role | text | 'member' \| 'deputy' \| 'chair' \| 'vice_chair' \| 'minister' \| 'prime_minister' \| 'speaker' |
| title | text | the role as the source names it, e.g. a minister's portfolio |
| constituency_fi | text | Eduskunta electoral district |
| constituency_sv | text |  |
| party_id | integer | → party |
| starts_on | text | YYYY-MM-DD; for source 'ballots', the first vote seen |
| ends_on | text | NULL = current; for 'ballots', the last vote seen |
| source | text | 'eduskunta' \| 'ballots' \| 'manual' |

### election_result

| column | type | note |
|---|---|---|
| organisation (PK) | text |  |
| held_on (PK) | text | election day, YYYY-MM-DD |
| party (PK) | text | the source's abbreviation |
| party_slug | text | party.slug, when Vahti has the party |
| name_fi | text |  |
| name_sv | text |  |
| name_en | text |  |
| seats | integer |  |
| votes | integer |  |
| source | text |  |

## Bookkeeping

### run_log

| column | type | note |
|---|---|---|
| id (PK) | integer |  |
| started_at | text |  |
| finished_at | text |  |
| source | text |  |
| fetched | integer |  |
| parsed | integer |  |
| failed | integer |  |
| error | text |  |

### llm_cache

| column | type | note |
|---|---|---|
| key (PK) | text |  |
| backend | text | cache id, e.g. 'codex:default', 'rules:v1' |
| prompt_version | text |  |
| prompt_sha256 | text |  |
| response | text |  |
| duration_s | real |  |
| created_at | text |  |
