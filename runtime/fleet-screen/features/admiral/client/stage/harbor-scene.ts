/**
 * 하늘·바다·함대·부두·대기·밀물 WebGL2 렌더러.
 *
 * three.js 없이 WebGL2 셰이더를 직접 작성한다. 좌표는 모두 화면 픽셀(왼쪽 위가 0,0).
 * 그리는 순서: 하늘과 바다 → 먼 배부터(반영·연기·선체·포말) → 부두 → 대기(안개·해무리·탐조등·예포·비네트).
 * 다크(uDay=0)는 밤 항구에서 일출, 라이트(uDay=1)는 해무 낀 아침 바다에서 해가 구름을 가른다.
 */
import { linkStageProgram } from "./gl-program.js";
import { FLEET_SHIP_H, FLEET_SHIP_W, FLEET_SHIP_WL, getFleetSheets } from "./fleet-art.js";

const HEAD_GLSL = `#version 300 es
precision highp float; precision highp sampler2DArray;
uniform vec2 uRes; uniform float uScale,uT,uHz,uQy,uSunX,uLift,uDawn,uBlaze,uRush,uScroll,uFlash,uDim,uDay;
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
const mat2 M2=mat2(1.6,1.2,-1.2,1.6);
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=M2*p;a*=.5;}return s;}
float fbm3(vec2 p){float a=.5,s=0.;for(int i=0;i<3;i++){s+=a*vn(p);p=M2*p;a*=.5;}return s;}
vec3 tone(vec3 c){c=max(c,0.);c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);c=pow(clamp(c,0.,1.),vec3(1./2.2));return mix(c,c*c*(3.-2.*c),.42);}
vec3 sunCol(){return uDay>.5?mix(vec3(1.12,.80,.48),vec3(1.38,.98,.54),uBlaze):mix(vec3(1.0,.34,.12),vec3(1.12,.56,.22),uBlaze);}
vec3 horizonCol(float x){float side=exp(-x*x*1.25);
  if(uDay>.5){vec3 m=mix(mix(vec3(.40,.465,.505),vec3(.66,.66,.62),side*side),mix(vec3(.36,.455,.52),vec3(1.45,1.02,.60),side*side),uDawn);return mix(m,mix(vec3(.34,.31,.32),vec3(.98,.60,.28),side*side),uBlaze);}
  vec3 n=vec3(.030,.044,.056),d=mix(vec3(.060,.050,.070),vec3(.62,.205,.075),side*side);return mix(mix(n,d,uDawn),mix(vec3(.150,.055,.040),vec3(.98,.36,.105),side*side),uBlaze);}
vec3 sky(vec2 p,float detail){
  float y=max(p.y,0.);
  if(uDay>.5){
    vec3 top=mix(mix(vec3(.160,.216,.264),vec3(.080,.180,.305),uDawn),vec3(.050,.128,.250),uBlaze),mid=mix(mix(vec3(.290,.356,.405),vec3(.290,.425,.540),uDawn),vec3(.330,.345,.390),uBlaze);
    vec3 c=mix(horizonCol(p.x),mid,smoothstep(0.,.17,y));c=mix(c,top,smoothstep(.10,.50,y));
    vec2 sun=vec2(p.x,p.y-uLift/uRes.y);float r=length(sun*vec2(1.,1.18));c+=sunCol()*(exp(-r*7.)*.60+exp(-r*2.6)*.16)*mix(.25+uDawn*.9,.58,uBlaze);
    float k=1./(y+.085);vec2 cp=vec2(p.x*k*.62+uT*.006+uScroll*.0002,k*.80+uT*.002);
    float f=fbm(cp),f2=fbm3(cp+vec2(-sign(p.x)*.10*min(1.,abs(p.x)*3.),.13)),den=smoothstep(.38,.74,f)*smoothstep(.0,.07,y),edge=clamp((f-f2)*3.2+.34,0.,1.);
    vec3 dark=mix(mix(vec3(.112,.146,.174),vec3(.092,.132,.176),uDawn),vec3(.066,.074,.104),uBlaze),lit=mix(vec3(.42,.46,.48),vec3(.58,.60,.60),uDawn)*(.55+.45*exp(-r*1.2))+sunCol()*exp(-r*1.9)*mix(.25+uDawn*.95,1.05,uBlaze);
    c=mix(c,dark+lit*edge*edge,den*mix(.84,.92,max(uDawn,uBlaze)));
    c+=vec3(1.,.82,.55)*uFlash*(.08+den*.22)*exp(-abs(p.y-.08)*4.);
    float disc=smoothstep(.0035,-.0035,length(sun)-.088);c=mix(c,vec3(5.2,4.4,3.0),disc*uBlaze*(1.-den*.45)*smoothstep(-.02,.03,p.y));
    if(uBlaze>.01){float a=atan(sun.x,sun.y+.04);float ray=pow(fbm3(vec2(a*5.5,uT*.05)),2.4)*2.6;c+=sunCol()*ray*exp(-r*2.0)*uBlaze*.44*smoothstep(-.01,.06,p.y);}
    return c;
  }
  vec3 top=mix(mix(vec3(.0035,.0060,.0105),vec3(.0075,.0105,.0220),uDawn),vec3(.0120,.0085,.0130),uBlaze);
  vec3 mid=mix(mix(vec3(.012,.020,.028),vec3(.048,.032,.052),uDawn),vec3(.120,.038,.030),uBlaze);
  vec3 c=mix(horizonCol(p.x),mid,smoothstep(0.,.15,y));c=mix(c,top,smoothstep(.10,.46,y));
  vec2 sun=vec2(p.x,p.y-uLift/uRes.y);float r=length(sun*vec2(1.,1.18));
  c+=sunCol()*(exp(-r*8.)*.50+exp(-r*3.0)*.090)*mix(uDawn*uDawn*.8,1.25,uBlaze);
  if(detail>.5){
    vec2 g=p*uRes.y/2.2;float s=h21(floor(g)),tw=.7+.3*sin(uT*1.3+s*40.);c+=vec3(.75,.85,1.)*step(.9975,s)*smoothstep(.05,.3,y)*(1.-uDawn)*(1.-uBlaze)*tw*.8*smoothstep(.5,.1,length(fract(g)-.5))*h21(floor(g)+3.);
  }
  vec2 m=p-vec2(-.56,.35);c+=vec3(.10,.14,.17)*exp(-length(m)*6.5)*(1.-uDawn*.85)*(1.-uBlaze);
  float k=1./(y+.085);vec2 cp=vec2(p.x*k*.62+uT*.006+uScroll*.0002,k*.80+uT*.002);
  float f=fbm(cp),f2=fbm3(cp+vec2(-sign(p.x)*.10*min(1.,abs(p.x)*3.),.13));
  float den=smoothstep(.40,.72,f)*smoothstep(.0,.07,y);
  float edge=clamp((f-f2)*3.4+.32,0.,1.);
  vec3 dark=mix(mix(vec3(.0060,.0088,.0125),vec3(.020,.018,.028),uDawn),vec3(.022,.011,.014),uBlaze);
  vec3 lit=mix(vec3(.045,.060,.072)*exp(-length(m)*2.4)*1.6,vec3(.62,.19,.10)*exp(-r*1.9),uDawn);lit=mix(lit,vec3(1.55,.46,.13)*exp(-r*1.9),uBlaze);
  c=mix(c,dark+lit*edge*edge,den*.93);
  c+=vec3(1.,.78,.5)*uFlash*(.10+den*.30)*exp(-abs(p.y-.08)*4.);
  float disc=smoothstep(.0035,-.0035,length(sun)-.088);c=mix(c,vec3(3.4,2.3,1.2),disc*uBlaze*(1.-den*.55)*smoothstep(-.02,.03,p.y));
  if(uBlaze>.01){float a=atan(sun.x,sun.y+.04);float ray=pow(fbm3(vec2(a*5.5,uT*.05)),2.4)*2.6;c+=sunCol()*ray*exp(-r*2.4)*uBlaze*.34*smoothstep(-.01,.06,p.y);}
  return c;
}
`;

const FULL_VS = `#version 300 es
const vec2 P[3]=vec2[3](vec2(-1,-1),vec2(3,-1),vec2(-1,3));void main(){gl_Position=vec4(P[gl_VertexID],0,1);}`;

const QUAD_VS = `#version 300 es
uniform vec2 uRes;uniform vec4 uRect;uniform vec3 uTilt;out vec2 vUv;out vec2 vPx;
void main(){vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);vUv=q;vec2 p=uRect.xy+q*uRect.zw;vec2 d=p-uTilt.xy;float s=sin(uTilt.z),c=cos(uTilt.z);p=uTilt.xy+vec2(c*d.x-s*d.y,s*d.x+c*d.y);vPx=p;gl_Position=vec4(p/uRes*vec2(2,-2)+vec2(-1,1),0,1);}`;

const BACK_FS = HEAD_GLSL + `out vec4 o;
uniform vec2 uHouse;uniform float uSweep;
float land(float x){float e=(x-uHouse.x)/uRes.y;return exp(-e*e*26.)*.060+exp(-(e-.19)*(e-.19)*13.)*.078+(fbm3(vec2(x*.018,3.))-.45)*.016*exp(-e*e*4.);}
void main(){
  vec2 px=vec2(gl_FragCoord.x,uRes.y*uScale-gl_FragCoord.y)/uScale;float y=(uHz-px.y)/uRes.y,x=(px.x-uSunX)/uRes.y;vec3 c;
  if(y>=0.){
    c=sky(vec2(x,y),1.);
    float e=(px.x-uHouse.x)/uRes.y,L=land(px.x);
    float beam=0.;vec2 q=vec2(e,y-.158);float sw=cos(uSweep),dir=sign(sw);float al=q.x*dir;if(al>0.)beam=exp(-pow(q.y/(.004+al*.055),2.))*exp(-al*2.3)*pow(abs(sw),1.6);
    c+=vec3(.95,.86,.62)*mix(1.,.45,uDay)*(beam*.16+exp(-length(q)*46.)*(.35+.9*pow(max(0.,sin(uSweep)),18.))+pow(max(0.,sin(uSweep)),34.)*exp(-length(q)*9.)*.5)*(1.-uBlaze*.6);
    float tw=step(abs(e),.0062+(.158-y)*.030)*step(y,.150)*step(L*.6,y);vec3 rock=uDay>.5?mix(mix(vec3(.098,.128,.150),vec3(.046,.074,.096),uDawn),vec3(.034,.040,.054),uBlaze)+horizonCol(x)*.05:mix(vec3(.0040,.0060,.0085),vec3(.018,.012,.016),uDawn)+horizonCol(x)*.05;
    c=mix(c,rock*1.7+sunCol()*uDawn*.05*smoothstep(0.,-.006,e),tw);c=mix(c,rock*2.,step(abs(e),.0090)*step(abs(y-.152),.0022));c=mix(c,rock*2.,step(abs(e),.0040+(.172-y)*.18)*step(.164,y)*step(y,.173));
    c=mix(c,rock,smoothstep(.0012,-.0012,y-L));
  }else{
    float v=-y,z=.105/(v+.0045);vec2 w=vec2(x*z*3.1+uScroll*.0042,z*6.2);
    float near=smoothstep(0.,.42,v),t=uT;
    vec2 sw=vec2(.8,1.)*(sin(w.y*.55+w.x*.18-t*.42+fbm3(w*.12)*4.)*.5+sin(w.y*.31-w.x*.27-t*.30)*.5);
    float e=.05;vec2 r1=w*vec2(.62,1.5)+vec2(t*.10,-t*.36),r2=w*vec2(1.9,3.7)+vec2(-t*.22,-t*.62);
    float a=fbm3(r1),b=fbm3(r2);vec2 n=vec2(fbm3(r1+vec2(e,0))-a,fbm3(r1+vec2(0,e))-a)*5.5+vec2(fbm3(r2+vec2(e,0))-b,fbm3(r2+vec2(0,e))-b)*2.7;
    n=n*(.32+.78*near)*(1.+uRush*.7)+sw*.075;
    float fres=mix(.94,.30,smoothstep(0.,.36,v))*clamp(1.-n.y*.85,.35,1.25);
    vec2 rp=vec2(x+n.x*(.05+v*.45),v*.72+abs(n.y)*.16+n.y*.10+.004);
    vec3 deep=mix(mix(vec3(.0030,.0062,.0085),vec3(.010,.013,.019),uDawn),vec3(.013,.010,.013),uBlaze);
    if(uDay>.5)deep=mix(mix(vec3(.022,.046,.060),vec3(.012,.046,.068),uDawn),vec3(.012,.028,.044),uBlaze);
    c=mix(deep,sky(rp,0.),clamp(fres,0.,1.)*mix(mix(.86,.74,uBlaze),mix(.74,.62,uBlaze),uDay));
    float glit=pow(clamp(1.-abs(x+n.x*.42)/(.045+v*.33),0.,1.),2.)*smoothstep(.02,.55,a*.6+b*.75-.22+n.y*.4);c+=sunCol()*glit*mix(uDawn*mix(uDawn*.75,1.3,uDay),mix(1.75,1.55,uDay),uBlaze)*exp(-v*1.5);
    float moon=pow(clamp(1.-abs(x+.56+n.x*.5)/(.05+v*.30),0.,1.),2.)*smoothstep(.30,.75,a*.6+b*.7);c+=vec3(.085,.115,.135)*moon*(1.-uDawn)*(1.-uBlaze)*(1.-uDay);
    float cap=smoothstep(.70,.86,a*.55+b*.62+sw.x*.05)*near;c+=mix(mix(vec3(.05,.07,.08),horizonCol(x)*.6,max(uDawn,uBlaze)),vec3(.46,.52,.55),uDay)*cap*(.25+uRush*1.4);
    c+=vec3(1.,.75,.45)*uFlash*.22*exp(-v*4.)*(.4+a);
  }
  float fog=exp(-abs(y+.004)*uRes.y/13.)*(.42+.4*fbm3(vec2(x*3.-uT*.02,uT*.03)));c=mix(c,horizonCol(x)*mix(.86,.97,uDay),clamp(fog,0.,.82));
  o=vec4(tone(c)+(h21(px+fract(uT))-.5)*.012,1.);
}`;

const SHIP_FS = HEAD_GLSL + `in vec2 vUv;in vec2 vPx;out vec4 o;
uniform sampler2DArray uTex;uniform float uLayer,uMode,uLit,uFocus,uFar,uShade,uWl;uniform vec3 uHue;uniform vec4 uRect;
vec4 S(vec2 u){return u.x<0.||u.x>1.||u.y<0.||u.y>1.?vec4(0):texture(uTex,vec3(u,uLayer));}
void main(){
  vec2 u=vUv;vec2 px=1./uRect.zw;float x=(vPx.x-uSunX)/uRes.y;
  if(uMode>.5&&uMode<1.5){
    float d=vUv.y*uRect.w;float n=fbm3(vec2(vPx.x*.045+uScroll*.05,vPx.y*.16-uT*1.1)),n2=vn(vec2(vPx.x*.012,vPx.y*.33-uT*1.7));
    u=vec2(vUv.x+(n-.44)*(.012+d*.00042)+(n2-.5)*.006,uWl-(vUv.y*.62+.012+(n-.44)*.05));
    vec4 s=S(u);float fade=exp(-vUv.y*2.5)*s.a;vec3 c=(uDay>.5?mix(vec3(.040,.062,.074),vec3(.018,.036,.048),max(uDawn,uBlaze)):mix(vec3(.0025,.0045,.006),horizonCol(x)*.022,uDawn+uBlaze))+vec3(1.,.62,.26)*s.g*uLit*mix(1.5,.7,uDay)*exp(-vUv.y*1.2);
    float a=fade*(.80-.35*uFar);o=vec4(tone(c)*a,a);return;
  }
  vec4 s=S(u);
  if(uMode>1.5){
    float w=1.4,e=0.;for(int i=0;i<8;i++){float t=float(i)*.785;e=max(e,S(u+vec2(cos(t),sin(t))*px*w).a);}float ed=e*(1.-s.a)+s.a*(1.-min(min(S(u+vec2(px.x*w,0)).a,S(u-vec2(px.x*w,0)).a),min(S(u+vec2(0,px.y*w)).a,S(u-vec2(0,px.y*w)).a)));
    float scan=.5+.5*sin(vPx.x*.055-uT*3.6);if(vUv.y>uWl)discard;float a=clamp(ed*.95+s.a*(.16+.10*scan),0.,1.)*uShade;o=vec4((uDay>.5?mix(vec3(.10,.36,.52),vec3(.02,.20,.34),ed):mix(vec3(.72,.90,1.),vec3(1),ed))*a,a);return;
  }
  if(s.a<.01||vUv.y>uWl+.012)discard;
  float up=1.-smoothstep(.0,uWl,vUv.y);
  vec3 amb=mix(mix(vec3(.060,.078,.092),vec3(.078,.070,.086),uDawn),vec3(.070,.050,.052),uBlaze);
  if(uDay>.5)amb=mix(mix(vec3(.088,.110,.126),vec3(.066,.088,.108),uDawn),vec3(.046,.046,.058),uBlaze);
  vec3 alb=mix(vec3(s.r),s.r*1.35*uHue,s.b*.85);
  vec3 c=alb*amb*(.55+.75*up);
  vec2 sd=normalize(vec2(uSunX-vPx.x,-(uHz-uLift-vPx.y)*0.+uHz-uLift-vPx.y));vec2 rp=sd*px*mix(2.1,1.5,uFar);
  float rim=.80*clamp(s.a-S(u+rp*.75).a,0.,1.)+.30*clamp(s.a-S(u+rp*2.2).a,0.,1.);
  float topRim=clamp(s.a-S(u-vec2(0,px.y*1.7)).a,0.,1.);
  c+=sunCol()*rim*mix(uDawn*uDawn*.80,mix(1.9,1.8,uDay),uBlaze)*exp(-abs(x)*.7);
  c+=(uDay>.5?vec3(.40,.46,.50)*topRim*(1.-uBlaze*.7):vec3(.12,.16,.19)*topRim*(1.-uDawn*.7)*(1.-uBlaze));
  c+=horizonCol(x)*s.r*mix(uDawn*.08,.10,uBlaze)*exp(-abs(x)*.9);
  c+=vec3(1.45,.86,.38)*s.g*uLit*(1.-uBlaze*.25)*mix(1.,.62,uDay);
  float glow=0.;for(int i=0;i<6;i++){float t=float(i)*1.047;glow+=S(u+vec2(cos(t),sin(t))*px*3.6).g;}c+=vec3(.9,.46,.16)*glow*.035*uLit;
  c+=(vec3(.36,.35,.29)*s.r+vec3(.62,.58,.46)*topRim)*uFocus*(.55+.45*up)*(1.-uFar*.95);
  c+=vec3(1.,.66,.36)*uFlash*(s.r*.16+rim*.5);
  c=mix(c,horizonCol(x)*mix(.80,.92,uDay),uDay>.5?clamp(mix(.13,.0,max(uDawn,uBlaze))+uFar*mix(.50,.30,max(uDawn,uBlaze))+uFar*.22*(1.-up),0.,.8):uFar*(.34+.30*(1.-up)));
  float a=s.a*uShade;o=vec4(tone(c)*a,a);
}`;

const FOAM_FS = HEAD_GLSL + `in vec2 vUv;in vec2 vPx;out vec4 o;uniform float uFar,uSpeed,uShade;uniform vec4 uRect;
void main(){
  float L=uRect.z/1.40,X=(vPx.x-uRect.x-L*.24)/L,Y=vPx.y-uRect.y-uRect.w*.46;float v=uSpeed,k=L/900.;vec2 q=vec2(vPx.x*.030/k+uScroll*.030/k,vPx.y*.075/k)*.42;
  float n=fbm(q*2.1+vec2(0,-uT*.45)),n2=fbm(q*vec2(5.,6.5)+vec2(uT*.35,uT*.2)),tex=smoothstep(.34,.70,n2*.62+n*.46);
  float along=smoothstep(.045,.10,X)*smoothstep(.985,.94,X);
  float line=exp(-pow(Y/(1.5+k*6.*v),2.))*along*(.16+v*.55)*(.35+tex);
  float b=.945-X,front=smoothstep(-.012,.004,b);float crest=0.,wake=0.;
  if(v>.03){
    float hh=k*(30.*exp(-pow((b-.020)/.030,2.))+15.*exp(-max(b,0.)*9.))*v;
    float up=-Y-hh*(.72+n*.75);crest=smoothstep(k*5.,-k*7.,up)*smoothstep(k*13.,-k*3.,Y)*front*exp(-max(b,0.)*4.2)*(.30+tex*.95);
    float spray=smoothstep(.60,.78,n2)*exp(-pow((b-.012)/.040,2.))*smoothstep(k*78.*v,k*8.,-Y)*step(Y,0.)*front;crest=max(crest,spray*.55);
    float wd=k*(7.+max(b,0.)*46.);wake=exp(-pow((Y-k*(5.+max(b,0.)*30.))/wd,2.))*front*tex*exp(-max(b,0.)*.85)*smoothstep(1.24,.95,b)*.62*v;
  }
  float a=clamp(line+crest+wake,0.,.96);float x=(vPx.x-uSunX)/uRes.y;
  vec3 c=uDay>.5?mix(vec3(.56,.64,.67),vec3(.70,.62,.55),uBlaze):mix(vec3(.075,.105,.120),mix(vec3(.16,.115,.120),vec3(.34,.175,.120),uBlaze),max(uDawn,uBlaze));c+=sunCol()*smoothstep(.40,.75,n2)*mix(uDawn*.08,.55,uBlaze)*exp(-abs(x)*.9);c=mix(c,horizonCol(x)*.6,uFar*.45);
  a*=uShade*(1.-uFar*.30);o=vec4(tone(c)*a,a);
}`;

const SMOKE_FS = HEAD_GLSL + `in vec2 vUv;in vec2 vPx;out vec4 o;uniform float uAmt,uFar,uSeed;
void main(){
  float b=1.-vUv.x;float c0=.90-pow(b,.62)*.62,wd=.035+b*.34;vec2 q=vec2(b*4.2-uT*.42+uSeed,vUv.y*3.4+b*1.1);
  float n=fbm(q+fbm3(q*1.7+uT*.12)*.7);float d=exp(-pow((vUv.y-c0-(n-.48)*.30*b)/wd,2.))*smoothstep(.0,.04,b)*smoothstep(1.,.42,b)*smoothstep(.26,.62,n+.10);
  float x=(vPx.x-uSunX)/uRes.y;vec3 c=(uDay>.5?mix(vec3(.130,.150,.165),vec3(.085,.080,.088),uBlaze):mix(vec3(.010,.014,.018),mix(vec3(.030,.022,.028),vec3(.085,.040,.034),uBlaze),max(uDawn,uBlaze)))+sunCol()*pow(clamp((n-.42)*2.6,0.,1.),2.)*mix(uDawn*.10,.62,uBlaze)*exp(-abs(x)*1.2)+vec3(1,.7,.4)*uFlash*.12*n;
  float a=d*uAmt*(.86-.4*uFar);o=vec4(tone(c)*a,a);
}`;

const QUAY_FS = HEAD_GLSL + `out vec4 o;uniform vec4 uLamp[5];uniform vec4 uSpot[4];
void main(){
  vec2 px=vec2(gl_FragCoord.x,uRes.y*uScale-gl_FragCoord.y)/uScale;float y=px.y-uQy;if(y<0.)discard;
  float x=(px.x-uSunX)/uRes.y,D=(y-22.)/uRes.y;vec3 c;
  float wear=fbm(px*vec2(.012,.05));
  if(y<22.){
    float k=y/22.;c=vec3(.030,.033,.036)*(1.25-k*.75)*(.8+wear*.5);c+=mix(vec3(.05,.068,.08),horizonCol(x)*.55,max(uDawn,uBlaze))*smoothstep(2.2,0.,y);
    vec2 r=vec2(mod(px.x,46.)-23.,y-12.);c*=1.-.45*smoothstep(3.2,2.,length(r));c+=vec3(.03)*smoothstep(2.2,1.2,length(r-vec2(-.6,-.8)));c*=1.-.5*step(20.,y);if(uDay>.5)c=c*3.4+vec3(.045,.060,.070);
  }else{
    float z=1./(D+.075);vec2 w=vec2((px.x-uRes.x*.5)/uRes.y*z*1.05,z*1.55);
    vec2 g=abs(fract(w*vec2(.60,.42))-.5);float j=smoothstep(.492,.4995,max(g.x,g.y));
    float gr=fbm(w*vec2(3.1,2.7)),pud=smoothstep(.43,.60,fbm3(w*vec2(.55,.75)+9.));
    c=mix(mix(vec3(.0150,.0170,.0190),vec3(.026,.021,.022),uDawn),vec3(.052,.030,.024),uBlaze)*(.55+gr*.95);c*=1.-j*.62;
    float rough=(gr-.5)*30.*(1.-pud*.75);
    float sr=exp(-pow((px.x-uSunX+rough*1.4)/(uRes.y*(.050+D*.30)),2.));c+=sunCol()*sr*mix(uDawn*uDawn*.10,.50,uBlaze)*(.22+pud*.95)*exp(-D*2.4);
    c+=horizonCol(x)*pud*.085*exp(-D*4.);
    if(uDay>.5){
      vec3 stone=mix(mix(vec3(.168,.196,.212),vec3(.176,.196,.208),uDawn),vec3(.150,.122,.108),uBlaze)*(.58+gr*.80);stone*=1.-j*.34;
      vec3 wet=mix(vec3(.34,.40,.44),horizonCol(x),.55)*(.80+.25*gr);c=mix(stone,wet,pud*exp(-D*1.6)*.80+.08);
      c+=sunCol()*sr*mix(uDawn*.34,.70,uBlaze)*(.22+pud*.95)*exp(-D*2.4);}
    for(int i=0;i<5;i++){if(uDay>.5||uLamp[i].y<.01)continue;vec2 d=vec2(px.x-uLamp[i].x,y);vec3 lc=vec3(1.25,.72,.30)*uLamp[i].y;
      c+=lc*exp(-dot(d*vec2(.0062,.0098),d*vec2(.0062,.0098)))*(.055+gr*.050);c+=lc*exp(-pow((d.x+rough)/(5.+y*.055),2.))*exp(-y*.0115)*(.05+pud*.42);}
    for(int i=0;i<4;i++){vec4 s=uSpot[i];if(s.z<.01)continue;vec2 d=(px-s.xy)/vec2(s.w,s.w*.30);float r=dot(d,d);vec3 lc=i==0?vec3(1.05,.86,.42):vec3(.86,.92,1.);if(uDay>.5){float sh=exp(-dot(d*vec2(1.9,2.7)-vec2(0.,.2),d*vec2(1.9,2.7)-vec2(0.,.2)));c*=1.-sh*.62*s.z;c+=lc*s.z*exp(-r*1.5)*.10;continue;}
      c+=lc*s.z*exp(-r*1.7)*(.085+gr*.09);float rf=exp(-pow((px.x-s.x+rough*.6)/(s.w*.40),2.))*smoothstep(s.y-2.,s.y+10.,px.y)*exp(-max(0.,px.y-s.y)*.022);c+=lc*s.z*rf*(.03+pud*.13);}
    c*=mix(mix(.62,.80,uDay),1.,smoothstep(0.,14.,y-22.));
  }
  float v=length((px-uRes*vec2(.5,.46))/uRes*vec2(1.25,1.));c*=1.-smoothstep(.42,.95,v)*mix(.62,.20,uDay);
  o=vec4(tone(c)+(h21(px+fract(uT))-.5)*.010,1.);
}`;

const ATMO_FS = HEAD_GLSL + `out vec4 o;uniform vec4 uBeam[8];uniform vec4 uMuz[12];
void main(){
  vec2 px=vec2(gl_FragCoord.x,uRes.y*uScale-gl_FragCoord.y)/uScale;float y=(uHz-px.y)/uRes.y,x=(px.x-uSunX)/uRes.y;vec3 add=vec3(0);float a=0.;
  vec2 sun=vec2(x,y-uLift/uRes.y);float r=length(sun);
  add+=sunCol()*(exp(-r*7.5)*.17+exp(-r*2.4)*.030)*uBlaze*mix(1.,.42,uDay);add+=sunCol()*exp(-r*4.2)*.05*uDawn*(1.-uBlaze);
  float air=.55+.9*fbm3(vec2(px.x*.006-uT*.05,px.y*.009+uT*.02));
  for(int i=0;i<8;i++){vec4 b=uBeam[i];if(b.w<.01)continue;vec2 d=px-b.xy,k=vec2(cos(b.z),-sin(b.z));float al=dot(d,k);if(al<0.)continue;float ac=abs(d.x*k.y-d.y*k.x);float w=1.6+al*.020;float I=exp(-pow(ac/w,2.))*exp(-al*.0021)*(1.5/(1.+al*.020)+.30);add+=vec3(.78,.88,1.)*I*air*b.w*.15;add+=vec3(.9,.95,1.)*exp(-dot(d,d)*.030)*b.w*.45;}
  vec3 sm=vec3(0);float sa=0.;
  for(int i=0;i<12;i++){vec4 m=uMuz[i];if(m.w<1.)continue;vec2 d=(px-m.xy)/m.w;
    if(m.z>0.){float al=d.x,ac=abs(d.y+d.x*.16);float jet=exp(-pow(ac/(.030+max(al,0.)*.17),2.))*smoothstep(-.02,.03,al)*exp(-al*2.6)*(.45+1.1*fbm3(d*vec2(5.,9.)-vec2(uT*9.,0.)));float q=length(d*vec2(1.,1.5));add+=vec3(2.2,1.15,.42)*jet*m.z*1.5+vec3(1.9,1.1,.5)*exp(-q*q*90.)*m.z+vec3(.8,.36,.12)*exp(-q*3.4)*m.z*.34;}
    else{float k=1.+m.z,f=-m.z;vec2 e=(d-vec2(.30+k*.10-k*k*.95,-.07-k*.26))/(.20+k*.62);float b=smoothstep(1.,.1,length(e*vec2(.8,1.2))+(fbm(d*3.4+vec2(k*1.4,uT*.12))-.5)*1.5);float a1=b*f*.62;vec3 c1=uDay>.5?mix(vec3(.30,.29,.29),vec3(1.05,.80,.55),clamp(.5-e.y*.5,0.,1.)*uBlaze):mix(vec3(.10,.062,.050),vec3(.62,.30,.14),clamp(.5-e.y*.5,0.,1.)*uBlaze);sm=mix(sm,c1,a1);sa=sa+(1.-sa)*a1;}}
  float bank=smoothstep(-.105,-.01,y)*smoothstep(.075,-.004,y)*smoothstep(.36,.74,fbm(vec2(x*2.1-uT*.014-uScroll*.0006,y*15.+uT*.02)));
  vec3 fc=horizonCol(x)*mix(.62,.98,uDay);float fa=bank*(uDay>.5?mix(mix(.72,.30,uDawn),.24,uBlaze):mix(.46,.34,uBlaze));
  float v=length((px-uRes*vec2(.5,.48))/uRes*vec2(1.12,1.));float vig=smoothstep(.40,.98,v)*.58;if(px.y>uQy)vig=0.;
  vec3 col=tone(fc)*fa;a=fa;col=col*(1.-sa)+tone(sm)*sa;a=a+(1.-a)*sa;if(uDay>.5)vig*=.34;col=col*(1.-vig)+vec3(.20,.27,.32)*vig*uDay;a=a+(1.-a)*vig;col+=tone(add*1.0)*step(px.y,uQy+2000.*step(.5,uBlaze));
  float dm=uDim;vec3 dc=vec3(0);if(uDay>.5){dm=clamp(uDim*1.16*(.86+.34*fbm(vec2(x*1.7-uT*.05,y*3.+uT*.03))),0.,.985);dc=tone(mix(vec3(.56,.62,.655),horizonCol(x)*1.04,.35));}col=mix(col,dc,dm);a=mix(a,1.,dm);o=vec4(col,a);
}`;

const TIDE_FS = `#version 300 es
precision highp float;out vec4 o;uniform vec2 uRes;uniform float uScale,uT,uLevel,uBright,uVel,uDay;
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*vn(p);p=mat2(1.6,1.2,-1.2,1.6)*p;a*=.5;}return s;}
void main(){
  vec2 px=vec2(gl_FragCoord.x,uRes.y*uScale-gl_FragCoord.y)/uScale;
  float sw=sin(px.x*.0042+uT*.9)*20.+sin(px.x*.0093-uT*1.25)*11.+(fbm(vec2(px.x*.010+uT*.32,uT*.45))-.5)*58.;
  float s=mix(uRes.y+70.,-90.,uLevel)+sw,d=px.y-s;
  float spray=0.;if(d<0.){vec2 g=vec2(px.x,px.y+uT*70.)/7.;float r=h21(floor(g));spray=step(.972,r)*exp(d*.030)*smoothstep(.5,.1,length(fract(g)-.5))*min(1.,abs(uVel)*1.6);if(spray<.01){o=vec4(0);return;}}
  float n=fbm(vec2(px.x*.022+uT*.2,d*.055-uT*.6)),n2=fbm(vec2(px.x*.07-uT*.3,d*.13-uT*1.1));
  float shaft=pow(fbm(vec2(px.x*.012-d*.0025+uT*.05,uT*.12)),2.6)*exp(-d*.0030);
  vec3 deep=mix(vec3(.010,.022,.030),vec3(.10,.115,.115),uBright),up=mix(vec3(.040,.095,.110),vec3(.86,.62,.38),uBright);if(uDay>.5){deep=mix(vec3(.150,.315,.375),vec3(.52,.50,.44),uBright);up=mix(vec3(.50,.70,.735),vec3(1.,.86,.64),uBright);}
  vec3 c=mix(deep,up,exp(-max(d,0.)*.0062))+mix(vec3(.20,.34,.36),vec3(1.,.82,.55),uBright)*shaft*(.55+.4*uBright);
  float foam=exp(-max(d,0.)*.052)*smoothstep(.40,.66,n2+.18*exp(-max(d,0.)*.08))+exp(-max(d,0.)*.24)*.65+exp(-pow(d*.013-n*1.2,2.))*.10;
  c=mix(c,mix(mix(vec3(.50,.60,.62),vec3(.93,.97,.98),uDay),vec3(1.,.95,.86),uBright),clamp(foam,0.,1.)*.85);
  float a=d>0.?mix(.90,1.,smoothstep(0.,150.,d)):spray*.8;if(d<=0.)c=uDay>.5?vec3(.42,.60,.64):mix(vec3(.62,.70,.72),vec3(1.,.95,.85),uBright);
  o=vec4(c*a,a);
}`;

interface UniformEntry {
  readonly loc: WebGLUniformLocation | null;
  readonly type: number;
}

type UniformValue = number | readonly number[] | Float32Array;

interface CompiledProgram {
  readonly program: WebGLProgram;
  readonly use: (uniforms: Readonly<Record<string, UniformValue>>) => void;
}

async function buildProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string, alive: () => boolean): Promise<CompiledProgram | null> {
  const program = await linkStageProgram(gl, vsSrc, fsSrc, alive);
  if (!program) return null;
  const uniforms: Record<string, UniformEntry> = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i += 1) {
    const info = gl.getActiveUniform(program, i);
    if (!info) continue;
    const key = info.name.replace("[0]", "");
    uniforms[key] = { loc: gl.getUniformLocation(program, info.name), type: info.type };
  }
  const set = (values: Readonly<Record<string, UniformValue>>) => {
    for (const key in values) {
      const entry = uniforms[key];
      if (!entry || entry.loc === null) continue;
      const val = values[key]!;
      if (entry.type === gl.FLOAT) gl.uniform1f(entry.loc, val as number);
      else if (entry.type === gl.FLOAT_VEC2) gl.uniform2fv(entry.loc, val as Float32Array | number[]);
      else if (entry.type === gl.FLOAT_VEC3) gl.uniform3fv(entry.loc, val as Float32Array | number[]);
      else if (entry.type === gl.FLOAT_VEC4) gl.uniform4fv(entry.loc, val as Float32Array | number[]);
      else gl.uniform1i(entry.loc, val as number);
    }
  };
  return {
    program,
    use(values) {
      gl.useProgram(program);
      set(values);
    },
  };
}

function createGlContext(canvas: HTMLCanvasElement, alpha: boolean): { gl: WebGL2RenderingContext; vao: WebGLVertexArrayObject | null } | null {
  try {
    const gl = canvas.getContext("webgl2", {
      alpha,
      antialias: false,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
    });
    if (!gl) return null;
    const vao = gl.createVertexArray();
    if (vao) gl.bindVertexArray(vao);
    return { gl, vao };
  } catch {
    return null;
  }
}

function padVec4Array(list: readonly (readonly number[])[], maxCount: number): Float32Array {
  const out = new Float32Array(maxCount * 4);
  const count = Math.min(list.length, maxCount);
  for (let i = 0; i < count; i += 1) {
    out.set(list[i]!, i * 4);
  }
  return out;
}

const SHIP_ASPECT_H = FLEET_SHIP_H / FLEET_SHIP_W;
const SHIP_WL_RATIO = FLEET_SHIP_WL / FLEET_SHIP_H;

export interface HarborShipDraw {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly layer: number;
  readonly hue: readonly [number, number, number];
  readonly lit: number;
  readonly focus?: number;
  readonly far?: number;
  readonly shade?: number;
  readonly speed?: number;
  readonly smoke?: number;
  readonly seed?: number;
  readonly roll?: number;
  readonly ghost?: boolean;
}

export interface HarborDrawState {
  readonly t: number;
  readonly hz: number;
  readonly qy: number;
  readonly sunX: number;
  readonly lift: number;
  readonly dawn: number;
  readonly blaze: number;
  readonly rush: number;
  readonly scroll: number;
  readonly flash: number;
  readonly dim?: number;
  readonly day: boolean;
  readonly house: readonly [number, number];
  readonly lamps: readonly (readonly [number, number, number, number])[];
  readonly spots: readonly (readonly [number, number, number, number])[];
  readonly beams: readonly (readonly [number, number, number, number])[];
  readonly muzzles: readonly (readonly [number, number, number, number])[];
  readonly ships: readonly HarborShipDraw[];
}

export interface HarborSceneHandle {
  readonly ok: boolean;
  /** 처음 준비가 끝나면 풀린다. 그릴 수 없으면 false. */
  readonly ready: Promise<boolean>;
  readonly quality: number;
  size: (w: number, h: number, quality?: number) => void;
  draw: (state: HarborDrawState) => void;
  dispose: () => void;
}

export function createHarborScene(
  canvas: HTMLCanvasElement,
  options?: {
    /** 이것이 끝난 뒤에 준비한다. 여러 화면의 셰이더를 한꺼번에 맡기면 창이 끊긴다. */
    readonly after?: Promise<unknown>;
    readonly onContextLost?: () => void;
    readonly onContextRestored?: () => void;
  },
): HarborSceneHandle {
  let width = 0;
  let height = 0;
  let quality = 1;
  let gl: WebGL2RenderingContext | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let tex: WebGLTexture | null = null;
  let programs: {
    back: CompiledProgram;
    ship: CompiledProgram;
    foam: CompiledProgram;
    smoke: CompiledProgram;
    quay: CompiledProgram;
    atmo: CompiledProgram;
  } | null = null;
  let disposed = false;

  let generation = 0;

  const init = async (after?: Promise<unknown>): Promise<boolean> => {
    const mine = (generation += 1);
    const alive = () => !disposed && mine === generation;
    const created = createGlContext(canvas, false);
    if (!created) return false;
    gl = created.gl;
    vao = created.vao;
    const ctx = created.gl;
    const built: CompiledProgram[] = [];
    try {
      await after;
      for (const [vs, fs] of [
        [FULL_VS, BACK_FS], [QUAD_VS, SHIP_FS], [QUAD_VS, FOAM_FS], [QUAD_VS, SMOKE_FS], [FULL_VS, QUAY_FS], [FULL_VS, ATMO_FS],
      ] as const) {
        const next = alive() ? await buildProgram(ctx, vs, fs, alive) : null;
        if (!next) return false;
        built.push(next);
      }
      const sheets = getFleetSheets();
      tex = ctx.createTexture();
      ctx.bindTexture(ctx.TEXTURE_2D_ARRAY, tex);
      ctx.texStorage3D(ctx.TEXTURE_2D_ARRAY, 6, ctx.RGBA8, FLEET_SHIP_W, FLEET_SHIP_H, sheets.length);
      sheets.forEach((img, idx) => {
        ctx.texSubImage3D(ctx.TEXTURE_2D_ARRAY, 0, 0, 0, idx, FLEET_SHIP_W, FLEET_SHIP_H, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, img);
      });
      ctx.generateMipmap(ctx.TEXTURE_2D_ARRAY);
      ctx.texParameteri(ctx.TEXTURE_2D_ARRAY, ctx.TEXTURE_MIN_FILTER, ctx.LINEAR_MIPMAP_LINEAR);
      ctx.texParameteri(ctx.TEXTURE_2D_ARRAY, ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE);
      ctx.texParameteri(ctx.TEXTURE_2D_ARRAY, ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE);
      ctx.enable(ctx.BLEND);
      ctx.blendFunc(ctx.ONE, ctx.ONE_MINUS_SRC_ALPHA);
      const [back, ship, foam, smoke, quay, atmo] = built as [CompiledProgram, CompiledProgram, CompiledProgram, CompiledProgram, CompiledProgram, CompiledProgram];
      programs = { back, ship, foam, smoke, quay, atmo };
      return true;
    } catch {
      if (alive()) {
        gl = null;
        programs = null;
      }
      return false;
    }
  };

  const handleLost = (event: Event) => {
    event.preventDefault();
    generation += 1;
    programs = null;
    options?.onContextLost?.();
  };
  const handleRestored = () => {
    if (disposed) return;
    void init().then((ok) => {
      if (!ok || width <= 0 || height <= 0) return;
      canvas.width = Math.max(1, Math.round(width * quality));
      canvas.height = Math.max(1, Math.round(height * quality));
      options?.onContextRestored?.();
    });
  };

  const ready = init(options?.after);
  canvas.addEventListener("webglcontextlost", handleLost);
  canvas.addEventListener("webglcontextrestored", handleRestored);

  return {
    get ok() {
      return !disposed && gl !== null && programs !== null && !gl.isContextLost();
    },
    ready,
    get quality() {
      return quality;
    },
    size(w, h, nextQuality = quality) {
      width = w;
      height = h;
      quality = nextQuality;
      if (!gl || disposed) return;
      canvas.width = Math.max(1, Math.round(w * quality));
      canvas.height = Math.max(1, Math.round(h * quality));
    },
    draw(s) {
      if (disposed || !gl || !programs || gl.isContextLost() || width <= 0 || height <= 0) return;
      const all: Record<string, UniformValue> = {
        uRes: [width, height],
        uScale: quality,
        uT: s.t,
        uHz: s.hz,
        uQy: s.qy,
        uSunX: s.sunX,
        uLift: s.lift,
        uDawn: s.dawn,
        uBlaze: s.blaze,
        uRush: s.rush,
        uScroll: s.scroll,
        uFlash: s.flash,
        uDim: s.dim ?? 0,
        uDay: s.day ? 1 : 0,
      };
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.BLEND);
      programs.back.use({ ...all, uHouse: s.house, uSweep: s.t * 0.34 });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.BLEND);

      const sorted = [...s.ships].sort((a, b) => a.y - b.y);
      for (const r of sorted) {
        const w = r.w;
        const h = w * SHIP_ASPECT_H;
        const x = r.x - w / 2;
        const y = r.y - h * SHIP_WL_RATIO;
        const tilt = [r.x, r.y, r.roll ?? 0] as const;
        const base: Record<string, UniformValue> = {
          uLayer: r.layer,
          uLit: r.lit,
          uFocus: r.focus ?? 0,
          uFar: r.far ?? 0,
          uHue: r.hue,
          uWl: SHIP_WL_RATIO,
          uShade: r.shade ?? 1,
        };
        if (!r.ghost) {
          programs.ship.use({ ...all, ...base, uMode: 1, uRect: [x, r.y - 2, w, h * 1.15], uTilt: [r.x, r.y, 0] });
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          if ((r.smoke ?? 0) > 0.01) {
            const smokeAmt = r.smoke!;
            const sw = w * (0.75 + smokeAmt * 0.5);
            const sh = w * 0.3;
            programs.smoke.use({
              ...all,
              uAmt: smokeAmt,
              uFar: r.far ?? 0,
              uSeed: r.seed ?? 0,
              uRect: [r.x - sw * 0.98 + w * 0.02, r.y - h * SHIP_WL_RATIO * 0.62 - sh * 0.9, sw, sh],
              uTilt: tilt,
            });
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
        }
        programs.ship.use({ ...all, ...base, uMode: r.ghost ? 2 : 0, uRect: [x, y, w, h], uTilt: tilt });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (!r.ghost) {
          programs.foam.use({
            ...all,
            uFar: r.far ?? 0,
            uSpeed: r.speed ?? 0,
            uShade: r.shade ?? 1,
            uRect: [x - w * 0.24, r.y - w * 0.085, w * 1.4, w * 0.185],
            uTilt: [r.x, r.y, 0],
          });
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }
      if (s.qy < height) {
        programs.quay.use({ ...all, uLamp: padVec4Array(s.lamps, 5), uSpot: padVec4Array(s.spots, 4) });
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      programs.atmo.use({ ...all, uBeam: padVec4Array(s.beams, 8), uMuz: padVec4Array(s.muzzles, 12) });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", handleLost);
      canvas.removeEventListener("webglcontextrestored", handleRestored);
      if (gl && !gl.isContextLost()) {
        if (programs) {
          gl.deleteProgram(programs.back.program);
          gl.deleteProgram(programs.ship.program);
          gl.deleteProgram(programs.foam.program);
          gl.deleteProgram(programs.smoke.program);
          gl.deleteProgram(programs.quay.program);
          gl.deleteProgram(programs.atmo.program);
        }
        if (tex) gl.deleteTexture(tex);
        if (vao) gl.deleteVertexArray(vao);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
      programs = null;
      tex = null;
      vao = null;
      gl = null;
    },
  };
}

export interface TideOverlayHandle {
  readonly ok: boolean;
  /** 아직 준비하는 중이다. 실패와 달리 대신 그리지 않고 기다린다. */
  readonly pending: boolean;
  readonly ready: Promise<boolean>;
  size: (w: number, h: number) => void;
  draw: (t: number, level: number, bright: number, vel: number, day: boolean) => void;
  dispose: () => void;
}

export function createTideOverlay(canvas: HTMLCanvasElement): TideOverlayHandle {
  let gl: WebGL2RenderingContext | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let prog: CompiledProgram | null = null;
  let width = 0;
  let height = 0;
  let active = false;
  let disposed = false;

  const created = createGlContext(canvas, true);
  if (created) {
    gl = created.gl;
    vao = created.vao;
  }
  let pending = gl !== null;
  const ready = (async () => {
    try {
      if (gl) prog = await buildProgram(gl, FULL_VS, TIDE_FS, () => !disposed);
    } catch {
      gl = null;
    }
    pending = false;
    return prog !== null;
  })();

  return {
    get ok() {
      return !disposed && gl !== null && prog !== null && !gl.isContextLost();
    },
    get pending() {
      return pending;
    },
    ready,
    size(w, h) {
      width = w;
      height = h;
      if (!gl || disposed) return;
      canvas.width = Math.max(1, Math.round(w * 0.75));
      canvas.height = Math.max(1, Math.round(h * 0.75));
      active = true;
    },
    draw(t, level, bright, vel, day) {
      if (disposed || !gl || !prog || gl.isContextLost() || width <= 0 || height <= 0) return;
      if (level <= 0) {
        if (active) {
          gl.viewport(0, 0, canvas.width, canvas.height);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          active = false;
        }
        return;
      }
      active = true;
      gl.viewport(0, 0, canvas.width, canvas.height);
      prog.use({
        uRes: [width, height],
        uScale: 0.75,
        uT: t,
        uLevel: level,
        uBright: bright,
        uVel: vel,
        uDay: day ? 1 : 0,
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (gl && !gl.isContextLost()) {
        if (prog) gl.deleteProgram(prog.program);
        if (vao) gl.deleteVertexArray(vao);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
      prog = null;
      vao = null;
      gl = null;
    },
  };
}
