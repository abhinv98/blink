const $ = id => document.getElementById(id);
const form = $("note"), send = form.querySelector("button"), status = $("status");
send.disabled = false;
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (send.disabled) return;
  send.disabled = true;
  status.textContent = "Sending…";
  try {
    const result = await fetch("/api/contact", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    if (result.status === 429) {
      status.textContent = "Give it a minute and try again.";
      return;
    }
    if (!result.ok || !(await result.json()).saved) throw Error();
    form.reset();
    status.textContent = "Message received. Thank you!";
    react("mail");
  } catch {
    status.textContent = "I couldn’t save that. Check your details and try again.";
  } finally {
    send.disabled = false;
  }
});

const stage = $("top"), house = $("house"), canvas = $("actor"), c = canvas.getContext("2d");
const ink = "#0d2a1c", yellow = "#f6e016";
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const clamp = v => Math.min(1, Math.max(0, v));
const smooth = v => clamp(v) ** 2 * (3 - 2 * clamp(v));
const mix = (a,b,t) => a + (b-a)*t;
let lastPaint = 0;
let w, h, unit, ledge, perch, land, limit, seat, homeX, pixel, start, frame;
let reaction = "", reacted = -10, audio, audible = false, lastNote = -1;
const world = $("landscape"), g = world.getContext("2d");
house.hidden = false;
function measure() {
  w = stage.clientWidth;
  h = stage.clientHeight - 13;
  pixel = Math.min(devicePixelRatio, 2);
  canvas.width = w * pixel;
  canvas.height = (h+13) * pixel;
  world.width = w * pixel; world.height = 140 * pixel;
  unit = house.offsetWidth / 500;
  homeX = house.offsetLeft;
  seat = homeX + 236 * unit;
  perch = form.offsetLeft + form.offsetWidth * .26;
  ledge = form.offsetTop;
  land = w <= 760 ? .83 * w : form.offsetLeft - unit * 18;
  limit = homeX + house.offsetWidth + 12;
}
new ResizeObserver(measure).observe(stage);
measure();

function line(points, width = 4, color = ink) {
  c.beginPath();
  c.moveTo(points[0],points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i+1]);
  c.strokeStyle = color; c.lineWidth = width; c.stroke();
}
function pill(x,y,width,height,color) {
  c.beginPath(); c.roundRect(x,y,width,height,height/2); c.fillStyle = color; c.fill();
}
function text(value,x,y,size=18) {
  c.fillStyle = ink;
  c.font = "bold " + size + "px sans-serif";
  c.fillText(value,x,y);
}
function whistle(i) {
  if (!audible || lastNote === i) return;
  lastNote = i;
  const wave = audio.createOscillator(), gain = audio.createGain(), now = audio.currentTime;
  const hz = [784,988,1175,988,880,784,659,784][i%8];
  wave.frequency.setValueAtTime(hz*.93,now);
  wave.frequency.exponentialRampToValueAtTime(hz,now+.07);
  gain.gain.setValueAtTime(.001,now);
  gain.gain.exponentialRampToValueAtTime(.037,now+.045);
  gain.gain.exponentialRampToValueAtTime(.001,now+.26);
  wave.connect(gain).connect(audio.destination); wave.start();wave.stop(now+.28);
}
$("sound").onclick = () => {
  audio ||= new AudioContext();
  audio.resume();
  audible = !audible;
  $("sound").setAttribute("aria-pressed",audible);
  $("sound").textContent = audible ? "Sound on" : "Sound off";
  if (audible) whistle(0);
};

function react(what) {
  reaction = what;
  reacted = performance.now()/1000;
  if (what === "sky") house.classList.toggle("night");
  if (what === "light") house.classList.toggle("bright");
  const item = $(({leaf:"plant",music:"radio",coat:"coat",light:"lamp",sky:"window"})[what]);
  if (item && !reduced.matches) {
    item.style.transformBox = "fill-box";
    item.style.transformOrigin = what === "light" ? "top" : "bottom";
    item.animate({ transform:["rotate(0)","rotate(-9deg)","rotate(7deg)","rotate(-3deg)","rotate(0)"] },550);
  }
}
house.onclick = e => react(e.target.closest("button")?.dataset.act || "knock");

// The scenery moves in three planes, with the nearest tread locked to the feet.
function ground(offset,t) {
  g.setTransform(pixel,0,0,pixel,0,127);
  g.clearRect(0,-127,w,140);
  g.lineJoin=g.lineCap="round";
  g.save();
  g.scale(unit,unit);
  const width=w/unit, d=offset/unit;
  for (let j=0;j<2;j++) {
    g.fillStyle=j?"#d6e6d8":"#e7efe7";
    for(let i=-2;i<width/210+2;i++){
      const x=i*210+(d*(j?.48:.19)+j*94)%210;
      g.beginPath();g.ellipse(x,12,145,j?39:62+12*Math.cos(i*5),0,0,Math.PI*2);g.fill();
    }
  }
  for(let i=-2;i<width/215+1;i++){
    const x=i*215+(d*.63)%215;
    g.fillStyle="#a4c7ae";
    g.beginPath();g.roundRect(x,-55,25,61,14);g.fill();
    g.beginPath();g.roundRect(x+20,-36,21,49,12);g.fill();
    g.strokeStyle="#628e72";g.lineWidth=2;
    g.beginPath();g.moveTo(x+12,0);g.lineTo(x+12,-39);g.moveTo(x+12,-12);g.lineTo(x+29,-24);g.stroke();
  }
  g.strokeStyle=ink;g.lineWidth=2;
  for(let x=d%119-119;x<width;x+=119){
    g.beginPath();g.moveTo(x,-2);g.lineTo(x-5,-9);g.moveTo(x,-2);g.lineTo(x+5,-12);g.stroke();
    const dx=x+62+2*Math.sin(x*.1+t*3);
    g.beginPath();g.moveTo(x+62,0);g.lineTo(dx,-15);g.stroke();
    g.fillStyle="#fff";
    for(let i=0;i<5;i++){
      g.beginPath();g.arc(dx+Math.cos(i*1.257)*4,-17+Math.sin(i*1.257)*4,3.6,0,7);g.fill();
    }
    g.fillStyle=yellow;g.beginPath();g.arc(dx,-17,3.6,0,7);g.fill();g.stroke();
  }
  g.restore();
  g.fillStyle=ink;g.fillRect(0,-1,w,14);
  g.strokeStyle=yellow;g.lineWidth=3;
  for(let x=offset%40-40;x<w;x+=40){
    g.beginPath();g.moveTo(x,6);g.lineTo(x+17,6);g.stroke();
  }
}

// Body coordinates are in the same units as the illustrated room.
function person(t, now, phase, walk, jump, sit, climb) {
  const climbing = t < 2.15, jumping = t >= 2.65 && t < 3.52;
  const age = now - reacted, active = age < 2;
  const act = active ? reaction : "";
  const wave = ["coat","knock","mail"].includes(act);
  const sway = Math.cos(phase), bob = (1-Math.cos(phase*2))*2.2*walk;
  const breath = Math.sin(t*2.8)*sit;
  const reachCup = smooth((t-9.1)/.36)-smooth((t-9.5)/.54);
  const dance = act === "music" ? Math.sin(age*14) : 0;
  const bend = 21*Math.sin(Math.PI*clamp((t-2.24)/.41)) + 23*Math.sin(Math.PI*clamp((t-3.52)/.33)) - 5*Math.sin(Math.PI*clamp((t-3.85)/.23)) + 15*Math.sin(Math.PI*clamp((t-1.52)/.59));
  const hip = -44 + sit*9 + bend - bob;
  const shoulder = hip-32 + breath + bend*.43 - Math.abs(dance)*5;
  const lean = -6*walk + sit*6 + dance*7 - bend*.42 - reachCup*21 - 9*Math.sin(t*5)*Number(climbing);
  const sip = smooth((t-10)/.3) * (act === "tea" ? smooth(age*4)*smooth((2-age)*3) : smooth((Math.sin((t-10.1)*1.75)+.1)*1.6));
  const headY = shoulder-15 - (act === "knock" ? 5 : 0);
  const waving = wave && sit;
  // Knees and elbows bend between their anchored ends.
  for (const side of [-1,1]) {
    const u = (phase/(2*Math.PI)+(side===1?.5:0))%1;
    const swing = clamp((u-.5)*2);
    const lift = Math.sin(swing*Math.PI);
    const stride = u<.5 ? -22+88*u : 22-44*smooth(swing);
    const kneeUp = side===-1 ? Math.sin(Math.PI*clamp((t-1.02)/.81)) : 0;
    const toe = mix(mix(side*10,stride,walk) + side*jump*10 - 21*kneeUp,-26+side*8,sit);
    const footY = -4-lift*16*walk-jump*(side===1?30:19)-kneeUp*54;
    // Two equal-length leg segments bend towards the direction of travel.
    const dy=footY-hip, dist=Math.hypot(toe,dy)||1;
    const bendKnee=Math.sqrt(Math.max(0,24*24-dist*dist/4));
    const kx=mix(toe/2-dy*bendKnee/dist,toe-2,sit);
    const ky=mix((hip+footY)/2+toe*bendKnee/dist,hip,sit);
    line([0,hip,kx,ky,toe,footY],5);
    c.save(); c.translate(toe,footY);c.rotate(-lift*.65+side*jump*.65);
    pill(-11,-4,16,8,ink);line([-8,0,-4,0],2,yellow);c.restore();
  }
  line([0,hip,lean,shoulder-7],6);
  const pickup=smooth((t-9.48)/.56);
  const cupX = mix(-68,lean-34+13*sip,pickup), cupY = mix(-40,shoulder+13-18*sip,pickup);
  for (const side of [-1,1]) {
    const stride = side*sway*walk;
    let handX = lean+side*(12+18*jump)+stride*23;
    let handY = shoulder+29-16*Math.abs(stride)-jump*27;
    if (climbing) {
      const reach = 1-smooth((t-1.66)/.49);
      handX = mix(handX,side*23,reach);
      handY = mix(handY,-94*(1-climb),reach);
    }
    if (side===-1) {
      handX = mix(handX,cupX+7,smooth((t-9.08)/.38)); handY = mix(handY,cupY,smooth((t-9.08)/.38));
    } else if (waving) {
      handX = 38+9*Math.sin(age*18); handY = shoulder-26;
    }
    const elbow = waving && side===1 ? 34 : (lean+handX)/2+side*5+6*walk;
    line([lean,shoulder,elbow,(shoulder+handY)/2+7+8*jump,handX,handY],4.6);
    pill(handX-4,handY-4,8,8,ink);
  }
  c.save();
  c.translate(lean,headY);
  c.rotate((act==="sky"||act==="light" ? .28 : act==="leaf" ? -.25 : -.1*sip) + dance*.14 + sway*walk*.1 - .16*jump);
  pill(-31,-16,62,32,ink);
  const shut = t%3.4<.15 || sip>.92 || act==="leaf";
  for (const side of [-1,1]) {
    c.save();c.translate(side*13,0);
    c.beginPath(); c.moveTo(-9,-2); c.quadraticCurveTo(0,6,9,-2);
    if (shut) {
      c.strokeStyle=yellow;c.lineWidth=2.4;c.stroke();
      for(const dx of [-5,0,5]) line([dx,1,dx*1.26,4],2,yellow);
    } else {
      c.quadraticCurveTo(0,-12,-9,-2); c.fillStyle=yellow;c.fill();
      pill((waving?2:-2)-3,-5,6,6,ink);
    }
    c.restore();
  }
  c.restore();
  if (sit>.01) {
    c.save();c.translate(cupX,cupY);c.scale(sit,sit); c.rotate(sip*.58);
    c.beginPath();c.arc(10,0,5,0,Math.PI*2);c.lineWidth=3;c.strokeStyle=ink;c.stroke();
    c.beginPath();c.roundRect(-10,-7,20,15,[1,1,6,6]);c.fillStyle="white";c.fill();c.stroke();
    for(const dx of [-4,3]) {
      const v=(t*.8+(dx+4)/14)%1;
      c.globalAlpha=1-v;
      c.beginPath();c.moveTo(dx,-10);c.bezierCurveTo(dx+6,-14,dx-7,-18,dx+2*Math.sin(t*6),-20-13*v);
      c.lineWidth=1.8;c.stroke();
    }
    c.restore();
  }
  if (walk || act==="music") {
    const clock = walk ? t-4 : age;
    whistle(Math.max(0,Math.floor(clock*3.5)));
    for(let i=0;i<2;i++) {
      const u=(clock*1.4+i*.5)%1;
      c.globalAlpha=1-u;text(i?"♫":"♪",-45-u*28,headY-5-24*u,19); c.globalAlpha=1;
    }
  } else if (active) {
    text(({mail:"✉",tea:"♥",knock:"!",light:"!",sky:"☾",leaf:"♥",coat:"?"})[act]||"Hi!",-45,headY-22,21);
  }
}

let lastWorld, staticWorld;
function paint(ms) {
  const now=ms/1000, t = reduced.matches ? 11 : (ms-start)/1000;
  if (t>10 && ms-lastPaint < (reduced.matches ? 200 : 40)) { frame=requestAnimationFrame(paint); return; }
  lastPaint=ms;
  const progress=clamp((t-4.07)/4.58);
  // Ease only at departure and arrival, keeping the middle steps even.
  const ramp=.14;
  const p=(progress<ramp ? progress**2/(2*ramp) : progress>1-ramp ?
    1-ramp-(1-progress)**2/(2*ramp) : progress-ramp/2)/(1-ramp);
  const travel=limit+land-seat;
  const offset=limit*p;
  const sit=smooth((t-8.65)/.6);
  house.style.transform='translateX('+(offset-limit)+'px)';
  house.inert = t<8.65;
  house.classList.toggle("in-transit", t<8.65);
  c.setTransform(pixel,0,0,pixel,0,0);c.clearRect(0,0,w,h+13);
  c.lineCap=c.lineJoin="round";
  if (t<9 || lastWorld !== offset || reduced.matches !== staticWorld) {
    ground(offset,t);
    lastWorld=offset; staticWorld=reduced.matches;
  }
  const a=clamp((t-2.65)/.87), arc=4*a*(1-a);
  const climb = .42*smooth((t-.14)/.44)-.1*smooth((t-.58)/.35)+.68*smooth((t-.95)/1.03);
  const x=mix(perch,land,a)+(seat-land)*p;
  const y=mix(ledge+unit*94*(1-climb),h,a*a)-arc*unit*24;
  const inside=(x-homeX+limit-offset)/unit;
  $("door").style.transform="scaleX("+(-1.9+2.9*(smooth((489-inside)/62)-smooth((340-inside)/86)))+")";
  if(t<9) $("coat").style.transform="rotate("+(Math.sin(t*21)*7*Math.max(0,1-Math.abs(inside-447)/75))+"deg)";
  if(t>2.65) {
    c.save();c.translate(x,h-2);c.scale(unit,unit);
    c.fillStyle="rgba(13,42,28,.19)";c.beginPath();c.ellipse(0,0,12+19*a,3+2*a,0,0,Math.PI*2);c.fill();
    c.restore();
  }
  if(t>8.65){
    for(let i=0;i<3;i++){
      const v=(t*.41+i/3)%1;
      c.globalAlpha=(1-v)*.35*smooth((t-8.65)/.8);
      const size=unit*(7+v*18);
      pill(homeX+unit*(98-31*v+7*Math.sin(v*9))-size/2,h-unit*(207+54*v),size*1.4,size,"#729888");
    }
    c.globalAlpha=1;
  }
  c.save();
  if (t<2.1) {
    c.beginPath();c.rect(0,0,w,ledge+1);c.clip();
  }
  c.translate(x,y);c.scale(unit,unit);
  const walk = smooth(progress*7)*smooth((1-progress)*7);
  const roll=smooth((a-.08)/.78);
  if(a>0 && a<1){
    c.translate(0,-53);
    c.rotate((land<perch?-1:1)*roll*2*Math.PI);
    c.scale(1+.09*arc,1-.22*arc);
    c.translate(0,53);
  }
  person(t,now,travel*p/unit*Math.PI/44,walk,arc,sit,climb);
  c.restore();
  if (t<1.7) for(const side of [-1,1])pill(perch+side*23*unit-5*unit,ledge-3*unit,10*unit,8*unit,ink);
  if(t>=3.52 && t<4.11){
    const v=(t-3.52)/.59;
    c.save();c.translate(land,h);c.scale(unit,unit);c.globalAlpha=1-v;
    for(const side of [-1,1])for(let i=0;i<6;i++){
      const dx=side*(11+Math.sqrt(v)*(25+i*11)), dy=-5-(14+i%3*13)*Math.sin(v*Math.PI);
      const r=(1-v)*(4+i%3);
      pill(dx-r,dy-r,2*r,2*r,i%2?ink:yellow);
    }
    c.restore();
  }
  frame=requestAnimationFrame(paint);
}
function replay() { start=performance.now();reaction="";lastNote=-1; }
$("replay").onclick=()=>{replay();stage.scrollIntoView({block:"start",behavior:"instant"});};
replay();
new IntersectionObserver(([entry])=>{
  cancelAnimationFrame(frame);
  if(entry.isIntersecting)frame=requestAnimationFrame(paint);
}).observe(stage);
