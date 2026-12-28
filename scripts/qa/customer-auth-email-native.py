import os,subprocess,time,socketserver,threading,queue,http.server,urllib.request,urllib.error,json,base64,hashlib,random,string,email,sys,tempfile,shutil,re,argparse
from email.policy import default
from html.parser import HTMLParser
from urllib.parse import urlparse,parse_qs
from pathlib import Path
# Official auth release and embedded-postgres tools are installed separately.
# All listeners are loopback-only; no external SMTP or provider credentials.
parser=argparse.ArgumentParser()
parser.add_argument('tools_dir',type=Path,help='directory containing gotrue/auth, gotrue/migrations and node_modules/pg + embedded-postgres')
args=parser.parse_args()
base=args.tools_dir.resolve()
native=base/'node_modules/@embedded-postgres/linux-x64/native'
work=Path(tempfile.mkdtemp(prefix='tux-auth-native-qa-'))
templates=Path(__file__).resolve().parents[2]/'supabase/templates/customer-auth'

env=os.environ|{'LD_LIBRARY_PATH':str(native/'lib')}
smtpbox=queue.Queue()
class SMTP(socketserver.StreamRequestHandler):
 def handle(self):
  self.wfile.write(b'220 fixture mail capture\r\n')
  while True:
   raw=self.rfile.readline()
   if not raw:return
   cmd=raw.strip().upper()
   if cmd.startswith(b'EHLO'):self.wfile.write(b'250-localhost\r\n250 8BITMIME\r\n')
   elif cmd.startswith((b'HELO',b'MAIL FROM',b'RCPT TO',b'RSET',b'NOOP')):self.wfile.write(b'250 OK\r\n')
   elif cmd==b'DATA':
    self.wfile.write(b'354 End data with <CRLF>.<CRLF>\r\n')
    data=[]
    while True:
     line=self.rfile.readline()
     if line==b'.\r\n':break
     if not line:return
     data.append(line[1:] if line.startswith(b'..') else line)
    smtpbox.put(b''.join(data))
    self.wfile.write(b'250 OK queued locally\r\n')
   elif cmd==b'QUIT':self.wfile.write(b'221 Bye\r\n');return
   else:self.wfile.write(b'502 Not implemented\r\n')
class Server(socketserver.ThreadingTCPServer):allow_reuse_address=True;daemon_threads=True
class Template(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(templates),**kwargs)
 def log_message(self,*args):pass
servers=[Server(('127.0.0.1',55339),SMTP),http.server.ThreadingHTTPServer(('127.0.0.1',55337),Template)]
for srv in servers:threading.Thread(target=srv.serve_forever,daemon=True).start()
def pgsql_ready():
 for i in range(60):
  result=subprocess.run(['node','-e',"const {Client}=require(process.argv[1]);const c=new Client({host:'127.0.0.1',port:55334,user:'postgres',database:'postgres'});c.connect().then(()=>c.query('create schema if not exists auth;')).then(()=>c.end()).catch(()=>process.exit(1));",str(base/'node_modules/pg')],capture_output=True)
  if result.returncode==0:return
  time.sleep(.25)
 raise RuntimeError('PG not ready')
def request(path,body=None,token=None,expect=None):
 headers={'Content-Type':'application/json'}
 if token:headers['Authorization']='Bearer '+token
 req=urllib.request.Request('http://127.0.0.1:55335'+path,data=json.dumps(body).encode() if body is not None else None,headers=headers)
 if path=='/user' and body is not None:req.method='PUT'
 try:
  with urllib.request.urlopen(req,timeout=10) as r:status=r.status;value=json.loads(r.read() or '{}')
 except urllib.error.HTTPError as e:status=e.code;value=json.loads(e.read() or '{}')
 if expect is not None and status not in expect:raise AssertionError((path,status,value.get('error_code') or value.get('code') or value.get('error') or value.get('msg')))
 return status,value
class Parser(HTMLParser):
 def __init__(self):super().__init__();self.links=[]
 def handle_starttag(self,tag,attrs):
  if tag=='a':self.links.append(dict(attrs).get('href'))
def capture(purpose):
 msg=email.message_from_bytes(smtpbox.get(timeout=15),policy=default)
 html=msg.get_body(preferencelist=('html',)).get_content()
 p=Parser();p.feed(html)
 assert len(p.links)==1
 u=urlparse(p.links[0])
 assert u.scheme=='http' and u.hostname=='127.0.0.1' and u.port==55337 and u.path=='/account/email-action' and not u.query
 q=parse_qs(u.fragment);assert q['type']==[purpose] and len(q['token_hash'])==1 and len(q)==2
 assert re.fullmatch(r'(?:pkce_)?(?:[0-9a-f]{56}|[0-9a-f]{64})',q['token_hash'][0])
 assert msg['Subject']==('Confirm your TUX account' if purpose=='signup' else 'Reset your TUX password')
 assert not any(x in html for x in ('<img','<script','<iframe'))
 print('PASS local GoTrue MIME',purpose,'actual rendered one-time link only',flush=True)
 return q['token_hash'][0]
def challenge():
 v=base64.urlsafe_b64encode(os.urandom(48)).rstrip(b'=').decode()
 return base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b'=').decode()
pg=auth=None
try:
 if not (work/'PG_VERSION').exists():subprocess.run([str(native/'bin/initdb'),'-D',str(work),'-A','trust','-U','postgres','--no-locale'],env=env,check=True,stdout=subprocess.DEVNULL)
 pg=subprocess.Popen([str(native/'bin/postgres'),'-D',str(work),'-h','127.0.0.1','-p','55334','-k',''],env=env,stdout=open(work/'pg.log','w'),stderr=subprocess.STDOUT)
 pgsql_ready()
 cfg=os.environ|{'GOTRUE_DB_DRIVER':'postgres','GOTRUE_DB_DATABASE_URL':'postgresql://postgres@127.0.0.1:55334/postgres?sslmode=disable&search_path=auth,public','GOTRUE_DB_NAMESPACE':'auth','GOTRUE_DB_MIGRATIONS_PATH':str(base/'gotrue/migrations'),
 'API_EXTERNAL_URL':'http://127.0.0.1:55335','GOTRUE_API_HOST':'127.0.0.1','GOTRUE_API_PORT':'55335','GOTRUE_SITE_URL':'http://127.0.0.1:55337','GOTRUE_URI_ALLOW_LIST':'http://127.0.0.1:55337/account/confirm,http://127.0.0.1:55337/account/reset',
 'GOTRUE_JWT_SECRET':''.join(random.SystemRandom().choices(string.ascii_letters+string.digits,k=64)),'GOTRUE_JWT_EXP':'3600','GOTRUE_JWT_DEFAULT_GROUP_NAME':'authenticated','GOTRUE_EXTERNAL_EMAIL_ENABLED':'true','GOTRUE_DISABLE_SIGNUP':'false','GOTRUE_MAILER_AUTOCONFIRM':'false','GOTRUE_SMTP_HOST':'127.0.0.1','GOTRUE_SMTP_PORT':'55339','GOTRUE_SMTP_ADMIN_EMAIL':'noreply@example.invalid','GOTRUE_SMTP_SENDER_NAME':'TUX Burger','GOTRUE_SMTP_MAX_FREQUENCY':'1s','GOTRUE_RATE_LIMIT_EMAIL_SENT':'60',
 'GOTRUE_MAILER_TEMPLATES_CONFIRMATION':'http://127.0.0.1:55337/confirm-signup-cross-device.html','GOTRUE_MAILER_TEMPLATES_RECOVERY':'http://127.0.0.1:55337/reset-password-cross-device.html','GOTRUE_MAILER_SUBJECTS_CONFIRMATION':'Confirm your TUX account','GOTRUE_MAILER_SUBJECTS_RECOVERY':'Reset your TUX password','GOTRUE_MAILER_OTP_EXP':'120','GOTRUE_LOG_LEVEL':'error'}
 subprocess.run([str(base/'gotrue/auth'),'migrate'],cwd=base/'gotrue',env=cfg,stdout=open(work/'migrate.log','w'),stderr=subprocess.STDOUT,check=True)
 auth=subprocess.Popen([str(base/'gotrue/auth'),'serve'],cwd=base/'gotrue',env=cfg,stdout=open(work/'auth.log','w'),stderr=subprocess.STDOUT)
 for i in range(120):
  if auth.poll() is not None:raise RuntimeError('GoTrue start failed; inspect local log')
  try:
   with urllib.request.urlopen('http://127.0.0.1:55335/health',timeout=.5) as r:
    if r.status==200:break
  except Exception:time.sleep(.25)
 else:raise RuntimeError('Auth not ready')
 print('PASS native official GoTrue v2.200.0, PostgreSQL 17.12, local SMTP',flush=True)
 suffix=''.join(random.choices(string.ascii_lowercase,k=8))
 addr='fixture-'+suffix+'@example.invalid';old='fixture-password-old';new='fixture-password-new'
 request('/signup',{'email':addr,'password':old,'code_challenge':challenge(),'code_challenge_method':'s256'},expect=[200])
 t=capture('signup')
 request('/token?grant_type=password',{'email':addr,'password':old},expect=[400,403])
 # Confirm a signup token is not accepted as a recovery token; that wrong-type attempt must not consume it.
 request('/verify',{'token_hash':t,'type':'recovery'},expect=[400,403])
 status,v=request('/verify',{'token_hash':t,'type':'signup'},expect=[200])
 assert v.get('access_token') and v['user']['email']==addr and v['user'].get('email_confirmed_at')
 request('/verify',{'token_hash':t,'type':'signup'},expect=[400,403])
 request('/token?grant_type=password',{'email':addr,'password':old},expect=[200])
 print('PASS signup PKCE-origin token cross-device, wrong-type, replay and normal credential sign-in',flush=True)
 time.sleep(2)
 request('/recover',{'email':addr,'code_challenge':challenge(),'code_challenge_method':'s256'},expect=[200])
 t=capture('recovery')
 request('/verify',{'token_hash':t,'type':'signup'},expect=[400,403])
 status,v=request('/verify',{'token_hash':t,'type':'recovery'},expect=[200])
 assert v.get('access_token') and v['user']['email']==addr
 _,u=request('/user',token=v['access_token'],expect=[200]);assert u['id']==v['user']['id']
 request('/user',{'password':new},token=v['access_token'],expect=[200])
 request('/verify',{'token_hash':t,'type':'recovery'},expect=[400,403])
 request('/token?grant_type=password',{'email':addr,'password':old},expect=[400,403])
 request('/token?grant_type=password',{'email':addr,'password':new},expect=[200])
 print('PASS recovery purpose-specific token, replay, exact bearer password update and new credential sign-in',flush=True)
 # Force an unconsumed synthetic token outside the validity window in this disposable database.
 expired='fixture-expired-'+suffix+'@example.invalid'
 request('/signup',{'email':expired,'password':old,'code_challenge':challenge(),'code_challenge_method':'s256'},expect=[200])
 t=capture('signup')
 sql="update auth.users set confirmation_sent_at=now()-interval '10 minutes' where email=$1"
 node="const {Client}=require(process.argv[1]); const c=new Client({host:'127.0.0.1',port:55334,user:'postgres',database:'postgres'}); c.connect().then(()=>c.query(process.argv[2],[process.argv[3]])).then(r=>{if(r.rowCount!==1)throw Error('fixture missing')}).then(()=>c.end()).catch(()=>process.exit(1));"
 subprocess.run(['node','-e',node,str(base/'node_modules/pg'),sql,expired],check=True)
 request('/verify',{'token_hash':t,'type':'signup'},expect=[400,403])
 print('PASS actual one-time token expiry rejects unconsumed expired signup link',flush=True)
finally:
 if auth:auth.terminate();auth.wait(timeout=10)
 if pg:pg.terminate();pg.wait(timeout=10)
 for srv in servers:srv.shutdown();srv.server_close()
 shutil.rmtree(work,ignore_errors=True)
