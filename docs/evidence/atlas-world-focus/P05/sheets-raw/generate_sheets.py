#!/usr/bin/env python3
"""Generate the five P05 raw material sheets once each via OpenRouter."""
import base64, datetime, hashlib, json, mimetypes, pathlib, time, urllib.request, urllib.error
from io import BytesIO
from PIL import Image

OUT = pathlib.Path(__file__).resolve().parent
AUTH = pathlib.Path('/home/admin/.local/share/opencode/auth.json')
MODEL = 'openai/gpt-5.4-image-2'
PROBES = [0.22494, 0.224986]
SHEETS = [
 ('sea-water-planes','sea-water-planes.png','Seamless orthographic open-water height field, two scales of wind ripples, broken fine wavelets, grayscale, no sun path, shore, foam, text or perspective.','Target: square 1:1, 1024×1024 pixels.'),
 ('sky-cloud-density','sky-cloud-density.png','Seamless horizontal cylindrical tropical sky strip, scattered trade-wind cumulus with fine fringes and long clear gaps, monochrome cloud density on black, no land, ocean, sun or lettering.','Target: horizontal 4:1 strip, 2048×512 pixels.'),
 ('facade-modular','facade-modular.png','Orthographic modular tropical plaster façade, recessed shaded openings and simple timber screens, consistent floor rhythm, diffuse neutral light, no signs, people, plants or cast sun shadows.','Target: square 1:1, 1024×1024 pixels.'),
 ('roofscape-modular','roofscape-modular.png','Top-down orthographic modular flat-roof atlas on neutral background: pale concrete and membrane panels, subtle weathering and seams, low parapet edges, compact water tanks, vent stacks and simple shade pergolas cast without hard directional shadows; no text, pools, people or identifiable listing features.','Target: square 1:1, 1024×1024 pixels.'),
 ('canopy-cutout','canopy-cutout.png','Isolated broadleaf and fan palm crown clusters, neutral diffuse light, clean silhouette, no trunk shadow, transparent background.','Target: square 1:1, 512×512 pixels.'),
]

def load_ledger():
 p=OUT/'ledger.json'
 if p.exists(): return json.loads(p.read_text())
 return {'note':'Two earlier probes: model openai/gpt-5.4-image-2, 2 calls, $0.22494 + $0.224986 = $0.449926 (approximately $0.45). These are prior spend, not generated sheets.', 'model_id':MODEL,'prior_probe_calls':2,'prior_probe_costs':[0.22494,0.224986],'prior_probe_total_cost':sum(PROBES),'sheets':[]}

auth=json.loads(AUTH.read_text())
key=auth['openrouter']['key']
ledger=load_ledger()
for sid, filename, prompt, target in SHEETS:
 if any(x.get('sheet_id')==sid for x in ledger['sheets']):
  print('STOP: sheet already recorded:',sid); break
 body={'model':MODEL,'modalities':['image','text'],'messages':[{'role':'user','content':prompt+'\n\n'+target}]}
 req=urllib.request.Request('https://openrouter.ai/api/v1/chat/completions',data=json.dumps(body).encode(),headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'})
 start=time.monotonic(); stamp=datetime.datetime.now(datetime.timezone.utc).isoformat()
 try:
  with urllib.request.urlopen(req,timeout=180) as response: raw=response.read()
  result=json.loads(raw)
  message=result['choices'][0]['message']; images=message.get('images') or []
  if not images:
   print('STOP: response returned no image for',sid); break
  url=images[0]['image_url']['url']
  if not url.startswith('data:'):
   print('STOP: expected image data URL for',sid); break
  header, encoded=url.split(',',1); data=base64.b64decode(encoded)
 except Exception as exc:
  print('STOP: call failed for',sid, type(exc).__name__, str(exc)[:500]); break
 elapsed=round(time.monotonic()-start,3)
 dest=OUT/filename
 dest.write_bytes(data)
 im=Image.open(BytesIO(data)); width,height=im.size; fmt=im.format
 usage=result.get('usage') or {}
 cost=usage.get('cost')
 row={'sheet_id':sid,'file':filename,'prompt':prompt,'target_wording':target,'model_id':MODEL,'timestamp':stamp,'elapsed_s':elapsed,'actual_cost_usd':cost,'prompt_tokens':usage.get('prompt_tokens'),'completion_tokens':usage.get('completion_tokens'),'image_tokens':usage.get('image_tokens'),'sha256':hashlib.sha256(data).hexdigest(),'dimensions':[width,height],'format':fmt}
 ledger['sheets'].append(row)
 ledger['successful_sheet_cost_total']=sum((r.get('actual_cost_usd') or 0) for r in ledger['sheets'])
 ledger['cumulative_cost_including_probes']=ledger['prior_probe_total_cost']+ledger['successful_sheet_cost_total']
 (OUT/'ledger.json').write_text(json.dumps(ledger,indent=2)+'\n')
 print(json.dumps({'sheet_id':sid,'file':filename,'dimensions':[width,height],'format':fmt,'cost':cost,'elapsed_s':elapsed,'sha256':row['sha256'],'cumulative_including_probes':ledger['cumulative_cost_including_probes']}))
