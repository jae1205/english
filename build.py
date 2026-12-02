import hashlib
import json
from pathlib import Path
from random import Random
import re
import unicodedata

ROOT = Path(__file__).parent
PARTS = {'v': '동사', 'n': '명사', 'a': '형용사', 'r': '부사', 'p': '전치사', 'c': '접속사'}


def read_rows(name):
    for line in (ROOT / name).read_text(encoding='utf-8').splitlines():
        if line.startswith('@'):
            group = line[1:]
            continue
        label, pronunciation, expression = line.split('|')
        english, meanings = label.split(' ', 1) if label.count(' ') == 1 else re.split(
            r' (?=[~가-힣])', label, maxsplit=1
        )
        word, _, parts = english.partition('/')
        yield group, dict(
            word=word, pronunciation=pronunciation, meanings=meanings.split(','),
            partOfSpeech=[PARTS[p] for p in (parts or group).split(',')], expressions=[expression]
        )


original = [word for _, word in read_rows('original.tsv')]
original.insert(98, dict(word='reservation', pronunciation='레저베이션',
                        meanings=['예약', '유보'], partOfSpeech=['명사'],
                        expressions=['make a reservation']))
assert len(original) == 300
original_order = '|'.join(w['word'] for w in original)
expected_order = """participate|submit|arrange|cover|require|postpone|receive|attend|reduce|approve|notify|purchase|remain|confirm|provide|cancel|offer|complete|request|increase|invoice|employee|facility|revenue|appointment|requirement|budget|applicant|receipt|expense|policy|opportunity|employer|deadline|equipment|profit|department|contract|customer|schedule|eligible|approximately|reliable|temporary|appropriate|frequently|available|significant|permanent|additional|immediately|convenient|annual|efficient|previous|responsible|recently|necessary|successfully|current|reimburse|conduct|acquire|maintain|comply|authorize|resolve|extend|implement|negotiate|accommodate|inspect|determine|renew|establish|distribute|ensure|consider|process|recommend|itinerary|inventory|complaint|venue|qualification|shipment|inquiry|accommodation|representative|procedure|headquarters|refund|supplier|regulation|candidate|maintenance|agreement|branch|reservation|discount
allocate|assess|assign|assist|assume|attach|anticipate|clarify|compensate|contribute|coordinate|demonstrate|designate|eliminate|evaluate|exceed|facilitate|handle|inform|retain|agenda|alternative|asset|benefit|colleague|committee|competitor|consumer|convention|deficit|estimate|executive|expenditure|feedback|incentive|merchandise|objective|personnel|proposal|transaction|accurate|adequate|affordable|applicable|competitive|comprehensive|considerable|consistent|essential|exceptional|flexible|mandatory|outstanding|prospective|qualified|substantial|accordingly|formerly|promptly|respectively|adjust|adopt|advertise|apologize|appreciate|attract|compile|conclude|consult|deliver|discontinue|enroll|expand|expedite|incorporate|launch|obtain|oversee|relocate|verify|amenity|appliance|brochure|capacity|cargo|certificate|credential|directory|discrepancy|duration|extension|fare|inspection|premises|provision|renovation|subscription|vacancy|warehouse|warranty
delegate|commence|disclose|attain|deduct|foster|acknowledge|exempt|consolidate|defer|enhance|abide|generate|amend|convey|fulfill|cease|enforce|appoint|collaborate|acquisition|authorization|allocation|compensation|compliance|consensus|contingency|contribution|delegation|disclosure|eligibility|exception|fluctuation|implementation|liability|obligation|reimbursement|retention|specification|termination|abundant|adjacent|adverse|beneficial|compatible|complimentary|confidential|consecutive|defective|diverse|durable|exclusive|feasible|mutual|preliminary|consequently|deliberately|exclusively|regardless|subsequently|administer|advocate|ascertain|assure|bolster|certify|circulate|conform|conserve|dedicate|design|deteriorate|dispatch|endorse|formulate|initiate|merge|monitor|rectify|suspend|accrual|affiliate|amendment|appraisal|arrears|assessment|benchmark|bid|breach|circulation|deficiency|disbursement|entitlement|exemption|franchise|installment|inventory turnover|outlet|shortage|surplus"""
assert original_order == expected_order.replace('\n', '|'), [(a, b) for a, b in zip(original_order.split('|'), expected_order.replace('\n', '|').split('|')) if a != b][:8]


def normalized(word):
    return re.sub(r'[^a-z0-9]', '', unicodedata.normalize('NFKC', word).lower())


exclude = {
    'assessable', 'attachable', 'authorization form', 'survey form', 'reply form', 'name badge',
    'end-user', 'forward-looking', 'exploration', 'dependability', 'tool', 'moment',
    'write', 'use', 'ask', 'back', 'begin', 'draw', 'keep', 'thank', 'wait',
    'company', 'help', 'key', 'letter', 'number', 'hour', 'team', 'file', 'word',
    'lesson', 'grade', 'floor', 'machine', 'business', 'job', 'photograph', 'item',
    'problem', 'method', 'trouble', 'system', 'seat', 'website', 'user', 'driver',
    'legal counsel', 'choice', 'finding', 'model', 'formula', 'ceremony', 'exploration',
    'pass', 'start', 'move', 'find', 'run', 'early', 'late', 'free', 'quick',
    'already', 'soon', 'together', 'upstairs'
}
groups = {PARTS[part]: [] for part in ('v', 'n', 'a', 'r')}
seen = {normalized(w['word']) for w in original}
assert len(seen) == 300
for dataset in ('new1.tsv', 'new2.tsv', 'new3.tsv', 'new4.tsv', 'new5.tsv'):
    for _, word in read_rows(dataset):
        key = normalized(word['word'])
        group = groups.get(word['partOfSpeech'][0])
        if group is not None and key not in seen and word['word'] not in exclude:
            group.append(word)
            seen.add(key)

random = Random(650)
for group in groups.values():
    random.shuffle(group)

words = list(original)
for _ in range(9):
    for part, count in (('v', 20), ('n', 20), ('a', 15), ('r', 5), ('v', 20), ('n', 20)):
        group = groups[PARTS[part]]
        assert len(group) >= count, (part, len(group), count)
        words.extend(group[:count])
        del group[:count]

for index, word in enumerate(words, 1):
    word['id'] = index
    assert all(word[k] for k in ('word', 'pronunciation', 'meanings', 'partOfSpeech', 'expressions'))
    assert re.search(r'[가-힣]', word['pronunciation'])
    assert all(re.search(r'[가-힣]', m) for m in word['meanings'])
assert len(words) == len({normalized(w['word']) for w in words}) == 1200

deck = dict(schemaVersion=1, title='토익 650 단어장', goalScore=650,
            range='001–1200',
            words=words,
            rcInstruction='이 단어장의 word와 expressions를 활용해 목표 650점 난이도의 토익 RC 문제를 만들어 줘. Part 5·6 빈칸과 Part 7 지문 안에서 자연스럽게 활용하고, 정답과 해설은 내가 답을 제출한 뒤 제공해 줘.')
data = json.dumps(deck, ensure_ascii=False, indent=2)
(ROOT / 'TOEIC650-vocabulary.json').write_text(data + '\n', encoding='utf-8')
inline = json.dumps(deck, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
template = (ROOT / 'app-template.html').read_text(encoding='utf-8')
template = template.replace('<html lang="ko">', '<html lang="ko" data-progress-sync>', 1)
script = (ROOT / 'app.js').read_text(encoding='utf-8')
assert template.count('INSERT_DATA') == template.count('INSERT_SCRIPT') == 1
(ROOT / 'study' / 'index.html').write_text(
    template.replace('INSERT_DATA', inline).replace('INSERT_SCRIPT', script),
    encoding='utf-8',
)
print(f'Validated {len(words)} words, {len(original)} original; data {len(data)} chars; signature {hashlib.sha256(inline.encode()).hexdigest()[:12]}')

