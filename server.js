const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ROOT = path.join(__dirname, 'public');
const rooms = new Map();
const W = 900, H = 560;
const holes = [
  { start:[105,280], cup:[790,280], walls:[[35,35,865,18],[35,507,865,18],[35,35,18,490],[847,35,18,490]], blocks:[[310,95,28,160],[520,305,28,160]], sand:[[390,350,105,95]], water:[[590,95,105,90]], par:3 },
  { start:[105,450], cup:[790,105], walls:[[35,35,865,18],[35,507,865,18],[35,35,18,490],[847,35,18,490]], blocks:[[260,180,260,22],[620,270,22,170]], sand:[[330,300,130,90]], water:[[620,75,120,110]], par:4 },
  { start:[105,280], cup:[790,280], walls:[[35,35,865,18],[35,507,865,18],[35,35,18,490],[847,35,18,490]], blocks:[[250,70,24,175],[250,315,24,175],[460,180,24,200],[670,70,24,175],[670,315,24,175]], sand:[[360,65,100,90],[520,400,100,85]], water:[[390,220,120,120]], par:5 }
];
function freshRoom(code, host) { return { code, players:[host], hole:0, turn:0, balls:[], strokes:[], status:'lobby', shotActive:false }; }
function resetHole(room) {
  const h=holes[room.hole];
  room.balls=room.players.map((p,i)=>({x:h.start[0],y:h.start[1]+(i-(room.players.length-1)/2)*27,vx:0,vy:0,holed:false}));
  room.strokes=room.players.map(()=>0); room.turn=0; room.status='playing'; room.shotActive=false;
}
function send(ws,obj){ if(ws.readyState===1) ws.send(JSON.stringify(obj)); }
function publicState(room){return {type:'state',code:room.code,status:room.status,hole:room.hole+1,holeCount:holes.length,turn:room.turn,players:room.players.map((p,i)=>({id:p.id,name:p.name,strokes:room.strokes[i]||0,holed:!!(room.balls[i]&&room.balls[i].holed)})),balls:room.balls,course:holes[room.hole]};}
function broadcast(room){const s=JSON.stringify(publicState(room)); room.players.forEach(p=>{if(p.ws.readyState===1)p.ws.send(s)});}
function sendError(ws,message){send(ws,{type:'error',message});}
function collide(ball, course){
  for(const [x,y,w,h] of course.walls.concat(course.blocks)){
    const nx=Math.max(x,Math.min(ball.x,x+w)), ny=Math.max(y,Math.min(ball.y,y+h));
    let dx=ball.x-nx,dy=ball.y-ny,d=Math.hypot(dx,dy);
    if(d<9){if(d===0){dx=1;dy=0;d=1;} const push=9-d; ball.x+=dx/d*push;ball.y+=dy/d*push; const dot=ball.vx*dx/d+ball.vy*dy/d;if(dot<0){ball.vx-=1.72*dot*dx/d;ball.vy-=1.72*dot*dy/d;}}
  }
}
function step(room,dt){
  if(room.status!=='playing' || !room.shotActive) return;
  const course=holes[room.hole]; let moving=false;
  room.balls.forEach((b,i)=>{
    if(b.holed)return;
    b.x+=b.vx*dt; b.y+=b.vy*dt; collide(b,course);
    for(const [x,y,w,h] of course.water){
      if(b.x>x&&b.x<x+w&&b.y>y&&b.y<y+h){
        b.x=course.start[0]; b.y=course.start[1]+(i-(room.players.length-1)/2)*27;
        b.vx=0; b.vy=0; room.strokes[i]++;
      }
    }
    let slow=Math.exp(-1.55*dt);
    for(const [x,y,w,h] of course.sand) if(b.x>x&&b.x<x+w&&b.y>y&&b.y<y+h) slow=Math.exp(-4.8*dt);
    b.vx*=slow; b.vy*=slow;
    if(Math.hypot(b.vx,b.vy)<5){b.vx=0;b.vy=0;} else moving=true;
    if(Math.hypot(b.x-course.cup[0],b.y-course.cup[1])<15&&Math.hypot(b.vx,b.vy)<190){
      b.x=course.cup[0]; b.y=course.cup[1]; b.vx=0; b.vy=0; b.holed=true;
    }
  });
  if(moving){ broadcast(room); return; }
  room.shotActive=false;
  if(room.balls.every(b=>b.holed)) room.status='holeDone';
  else {
    for(let n=1;n<=room.players.length;n++){
      const next=(room.turn+n)%room.players.length;
      if(!room.balls[next].holed){room.turn=next;break;}
    }
  }
  broadcast(room);
}
const server=http.createServer((req,res)=>{
  let p;
  try { p=req.url==='/'?'/index.html':decodeURIComponent(req.url.split('?')[0]); }
  catch { res.writeHead(400); return res.end('Bad request'); }
  const file=path.resolve(ROOT,'.'+p);
  if(!file.startsWith(path.resolve(ROOT)+path.sep) && file!==path.resolve(ROOT,'index.html')){res.writeHead(403);return res.end();}
  fs.readFile(file,(e,data)=>{
    if(e){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});return res.end('Not found: '+p);}
    const ext=path.extname(file);
    const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
    res.writeHead(200,{'Content-Type':types[ext]||'application/octet-stream','Cache-Control':'no-store'});res.end(data);
  });
});
const wss=new WebSocketServer({server});
wss.on('connection',ws=>{
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw)}catch{return sendError(ws,'Geçersiz mesaj.');}
    if(m.type==='create'){
      let code; do{code=Math.random().toString(36).slice(2,7).toUpperCase()}while(rooms.has(code));
      const p={id:Math.random().toString(36).slice(2),name:String(m.name||'Oyuncu 1').slice(0,18),ws};
      const room=freshRoom(code,p);rooms.set(code,room);ws.room=code;
      send(ws,{type:'joined',id:p.id,host:true});broadcast(room);
    } else if(m.type==='join'){
      const room=rooms.get(String(m.code||'').toUpperCase());
      if(!room)return sendError(ws,'Bu oda bulunamadı.');
      if(room.status!=='lobby'||room.players.length>=4)return sendError(ws,'Oda dolu veya oyun başlamış.');
      const p={id:Math.random().toString(36).slice(2),name:String(m.name||'Oyuncu').slice(0,18),ws};
      room.players.push(p);ws.room=room.code;send(ws,{type:'joined',id:p.id,host:false});broadcast(room);
    } else {
      const room=rooms.get(ws.room);if(!room)return;
      if(m.type==='start'&&room.players[0].ws===ws&&room.players.length>=2&&room.status==='lobby'){resetHole(room);broadcast(room);}
      else if(m.type==='shot'&&room.status==='playing'&&!room.shotActive&&room.players[room.turn].ws===ws){
        const b=room.balls[room.turn],a=Number(m.angle),power=Math.max(80,Math.min(430,Number(m.power)));
        if(!b.holed&&Number.isFinite(a)&&Number.isFinite(power)){
          b.vx=Math.cos(a)*power;b.vy=Math.sin(a)*power;room.strokes[room.turn]++;room.shotActive=true;broadcast(room);
        }
      } else if(m.type==='next'&&room.status==='holeDone'&&room.players[0].ws===ws){room.hole=(room.hole+1)%holes.length;resetHole(room);broadcast(room);}
    }
  });
  ws.on('close',()=>{
    const room=rooms.get(ws.room);if(!room)return;
    room.players=room.players.filter(p=>p.ws!==ws);
    if(!room.players.length)rooms.delete(room.code);
    else {if(room.turn>=room.players.length)room.turn=0;if(room.status==='playing'){room.status='lobby';room.shotActive=false;}broadcast(room);}
  });
});
setInterval(()=>{for(const room of rooms.values())step(room,1/60);},1000/60);
server.listen(PORT,'0.0.0.0',()=>console.log(`BECO Mini Golf running on ${PORT}`));
