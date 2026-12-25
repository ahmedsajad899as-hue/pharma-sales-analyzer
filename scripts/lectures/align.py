# توقيت كل حرف وكل كلمة داخل تسجيل المدرّب (forced alignment) لحركة الشفاه والترجمة.
# النموذج: torchaudio MMS_FA (‏1.2GB، محلي بلا كلفة). يُشغَّل من build-lecture.mjs:
#   python align.py jobs.json    حيث jobs = [{pcm, phon, words, out}] و PCM ‏24kHz ‏16bit
# phon = ما لُفظ فعلاً بالحروف اللاتينية، words = كلمات النص. الناتج {chars:[[حرف,ث]], words:[ث]}
import json, re, sys, unicodedata
import torch, torchaudio
from torchaudio.pipelines import MMS_FA

AR = dict(zip('ابتثجحخدذرزسشصضطظعغفقكلمنهويىةءآأإؤئگچپڤ',
  ['a','b','t','th','j','h','kh','d','dh','r','z','s','sh','s','dh','t','dh',"'",'gh','f','q','k','l','m','n','h','w','y','a','a',"'",'a','a','i',"'","'",'g','ch','p','v']))
LETTERS = dict(a='ay',b='bi',c='si',d='di',e='i',f='ef',g='ji',i='ay',m='em',n='en',o='o',p='pi',r='ar',s='es',t='ti',x='eks')
def roman(w):
    if re.fullmatch(r'[A-Z]{2,4}s?', re.sub(r'[^A-Za-z]', '', w) or '-'): return ''.join(LETTERS.get(c, c) for c in re.sub('[^a-z]', '', w.lower()))
    s = ''.join(AR.get(c, c) for c in w.lower())
    return re.sub(r"[^a-z']", '', s) or '*'

LONG = {'ā':'a','ī':'i','ū':'u','ē':'e','ō':'o'}
def phones(text):
    """[(حرف للمحاذاة, حرف للشفاه)] — الحرف الكبير = صوت علة طويل."""
    out = []
    for c in unicodedata.normalize('NFC', text.lower()):
        if c in LONG: out.append((LONG[c], LONG[c].upper())); continue
        c = {'3': "'", '7': 'h', 'š': 'S', 'ʿ': "'", 'ʾ': "'", 'ʻ': "'", 'ġ': 'g', 'ḏ': 'd', 'ṯ': 't', '’': "'"}.get(c, c)
        c = unicodedata.normalize('NFD', c)[0]
        if c == 'S': out += [('s', 's'), ('h', 's')]
        elif re.match(r"[a-z']", c):
            if out and c in 'aiueo' and out[-1][1] == c: out[-1] = (out[-1][0], c.upper())   # aa ← A
            else: out.append((c, c))
        elif c.isspace() and out and out[-1][1] != ' ': out.append((None, ' '))
    return out

model, D = MMS_FA.get_model(with_star=True), MMS_FA.get_dict(star='*')
torch.set_num_threads(4)
def spans(em, chars, sec):
    ids = torch.tensor([[D.get(c, D['*']) for c in chars]], dtype=torch.int32)
    ali, score = torchaudio.functional.forced_align(em, ids, blank=0)
    s = torchaudio.functional.merge_tokens(ali[0], score[0].exp())
    return [(x.start * sec, x.end * sec, x.score) for x in s]

jobs = json.load(open(sys.argv[1], encoding='utf-8'))
with torch.inference_mode():
    for j in jobs:
        x = torch.frombuffer(bytearray(open(j['pcm'], 'rb').read()), dtype=torch.int16).float()[None] / 32768
        x = torchaudio.functional.resample(x, 24000, 16000)
        em, _ = model(x); sec = x.shape[1] / 16000 / em.shape[1]
        ph = [p for p in phones(j['phon'])]
        ts = iter(spans(em, [a for a, _ in ph if a], sec))
        chars, sc = [], []
        for a, b in ph:
            if a:
                t = next(ts); chars.append([b, round((t[0] + t[1]) / 2, 3)]); sc.append(t[2])
        rom = [roman(w) for w in j['words']]
        ws = spans(em, [c for w in rom for c in w], sec); words, i = [], 0
        for w in rom: words.append(round(ws[i][0], 3)); i += len(w)
        json.dump({'chars': chars, 'words': words, 'score': round(float(sum(sc) / len(sc)), 3)}, open(j['out'], 'w', encoding='utf-8'))
