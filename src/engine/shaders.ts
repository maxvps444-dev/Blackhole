// All GLSL used by the renderer. Written as GLSL ES 1-style source; three.js converts it to ES 3.00 for WebGL2.
// NOTE: three.js already declares `position`, `cameraPosition`, `viewMatrix`, `projectionMatrix` for ShaderMaterial.

export const NOISE = /* glsl */ `
float hash11(float p){ p=fract(p*.1031); p*=p+33.33; p*=p+p; return fract(p); }
float hash12(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float hash13(vec3 p3){ p3=fract(p3*.1031); p3+=dot(p3,p3.zyx+31.32); return fract((p3.x+p3.y)*p3.z); }
vec3 hash33(vec3 p3){ p3=fract(p3*vec3(.1031,.1030,.0973)); p3+=dot(p3,p3.yxz+33.33); return fract((p3.xxy+p3.yxx)*p3.zyx); }
float vnoise3(vec3 x){
  vec3 i=floor(x); vec3 f=fract(x); f=f*f*(3.-2.*f);
  return mix(mix(mix(hash13(i),hash13(i+vec3(1,0,0)),f.x), mix(hash13(i+vec3(0,1,0)),hash13(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash13(i+vec3(0,0,1)),hash13(i+vec3(1,0,1)),f.x), mix(hash13(i+vec3(0,1,1)),hash13(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fbm3(vec3 p, int oct){
  float a=.5; float s=0.; float n=0.;
  for(int i=0;i<6;i++){ if(i>=oct) break; s+=a*vnoise3(p); n+=a; p=p*2.03+vec3(1.7,9.2,3.1); a*=.5; }
  return s/max(n,1e-3);
}
vec3 bbColor(float T){
  T=clamp(T,1000.,40000.)/100.;
  float r = T<=66. ? 1. : clamp(1.292936*pow(T-60.,-0.1332047592),0.,1.);
  float g = T<=66. ? clamp(0.390081579*log(T)-0.631841444,0.,1.) : clamp(1.129890861*pow(T-60.,-0.0755148492),0.,1.);
  float b = T>=66. ? 1. : (T<=19. ? 0. : clamp(0.543206789*log(T-10.)-1.196254089,0.,1.));
  return pow(vec3(r,g,b),vec3(2.2));
}
`;

// ------------------------------------------------------------------ fullscreen helpers
export const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }
`;

// ------------------------------------------------------------------ sky bake (runs once per quality change)
export const SKY_BAKE_FRAG = /* glsl */ `
${NOISE}
uniform int uFace; uniform float uSize; uniform float uDensity;
varying vec2 vUv;
vec3 faceDir(vec2 uv){
  vec2 q=uv*2.-1.;
  if(uFace==0) return vec3(1.,-q.y,-q.x);
  if(uFace==1) return vec3(-1.,-q.y,q.x);
  if(uFace==2) return vec3(q.x,1.,q.y);
  if(uFace==3) return vec3(q.x,-1.,-q.y);
  if(uFace==4) return vec3(q.x,-q.y,1.);
  return vec3(-q.x,-q.y,-1.);
}
vec3 starTint(float h){ vec3 c=mix(vec3(1.,.62,.36),vec3(.62,.76,1.),h); return mix(c,vec3(1.),.35); }
vec3 starLayer(vec3 dir,float scale,float density,float size,float bright,float seed,float angPx){
  vec3 base=floor(dir*scale); vec3 acc=vec3(0.);
  for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++) for(int z=-1;z<=1;z++){
    vec3 cell=base+vec3(float(x),float(y),float(z));
    vec3 h=hash33(cell+seed);
    if(h.x>density) continue;
    vec3 c=cell+.5+(hash33(cell*1.31+seed+7.7)-.5)*.9;
    vec3 dc=normalize(c);
    float da=distance(dir,dc);
    float sig=angPx*size*(.6+.8*h.z);
    float s=exp(-da*da/(2.*sig*sig));
    float mag=pow(hash13(cell+seed*3.1),5.);
    acc+=starTint(h.y)*s*bright*(.18+mag*2.2);
  }
  return acc;
}
void main(){
  vec3 dir=normalize(faceDir(vUv));
  float angPx=1.6/uSize;
  vec3 G=normalize(vec3(.35,.92,.18));
  float lat=dot(dir,G);
  float band=exp(-lat*lat*14.);
  float dust=smoothstep(.45,.78,fbm3(dir*6.5+vec3(2.),5));
  vec3 col=vec3(0.);
  // nebulae (domain-warped fbm)
  vec3 q=dir*1.7;
  float w=fbm3(q*.8+3.1,3);
  float n1=fbm3(q*1.6+w*2.2,5);
  float n2=fbm3(q*3.3+w*1.4+11.,4);
  float mask=smoothstep(.40,.78,fbm3(dir*.9+7.,3));
  col+=mix(vec3(.05,.09,.42),vec3(.62,.10,.42),w)*smoothstep(.38,.8,n1)*mask*.85;
  col+=vec3(.95,.42,.12)*pow(smoothstep(.52,.92,n2),2.)*mask*.45;
  col+=vec3(.10,.50,.68)*smoothstep(.55,.9,n1*n2*1.7)*mask*.35;
  // milky-way band + dust lanes
  float mw=band*(.10+.30*fbm3(dir*5.,4));
  col+=mw*vec3(.95,.84,.72)*(1.-.85*dust);
  col*=1.-.55*dust*band;
  // star fields (faint, dense; sharp bright ones are drawn as instanced points)
  float dens=uDensity*(1.+2.2*band);
  vec3 st=starLayer(dir,55.,.022*dens,1.1,.7,1.,angPx)+starLayer(dir,120.,.011*dens,1.0,.8,5.,angPx)+starLayer(dir,260.,.0047*dens,.9,.9,9.,angPx);
  col+=st*0.;  // point-like stars are drawn as GPU points; a low-res cubemap would make them blocky
  // distant galaxies
  {
    vec3 p=dir*3.4; vec3 base=floor(p);
    for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++) for(int z=-1;z<=1;z++){
      vec3 cell=base+vec3(float(x),float(y),float(z));
      vec3 h=hash33(cell+31.7);
      if(h.x>.2) continue;
      vec3 c=cell+.5+(hash33(cell+2.2)-.5)*.6; vec3 cd=normalize(c);
      if(dot(dir,cd)<.9) continue;
      float S=.012+.03*h.y;
      vec3 u=(dir-cd*dot(dir,cd))/S;
      vec3 n=normalize(hash33(cell+8.8)*2.-1.);
      vec3 t1=normalize(cross(cd,n)); vec3 t2=cross(cd,t1);
      float ex=dot(u,t1); float ey=dot(u,t2)*(.22+.7*h.z);
      float r=length(vec2(ex,ey)); float an=atan(ey,ex);
      float arms=.5+.5*cos(2.*an-5.*log(r+.06)+h.y*40.);
      float v=exp(-r*r*3.)*.9+arms*exp(-r*1.8)*.8;
      vec3 gc=mix(vec3(1.,.82,.6),vec3(.6,.75,1.),smoothstep(0.,1.4,r));
      col+=gc*v*.55*(.5+h.z);
    }
  }
  // star clusters
  {
    vec3 p=dir*5.; vec3 base=floor(p);
    for(int x=-1;x<=1;x++) for(int y=-1;y<=1;y++) for(int z=-1;z<=1;z++){
      vec3 cell=base+vec3(float(x),float(y),float(z));
      vec3 h=hash33(cell+77.3);
      if(h.x>.07) continue;
      vec3 cd=normalize(cell+.5+(hash33(cell+4.1)-.5)*.7);
      float da=distance(dir,cd); float sg=.01+.02*h.y;
      float halo=exp(-da*da/(2.*sg*sg));
      float sp=step(.93,hash13(floor(dir*(uSize*4.5))));
      col+=halo*(vec3(.55,.65,1.)*.22+vec3(1.,.9,.8)*sp*1.2);
    }
  }
  gl_FragColor=vec4(min(col,vec3(1.5)),1.);
}
`;

export const SKY_DISPLAY_FRAG = /* glsl */ `
uniform samplerCube tSky; uniform mat3 uCamRot; uniform float uP00; uniform float uP11; uniform float uBright;
varying vec2 vUv;
void main(){
  vec2 n=vUv*2.-1.;
  vec3 d=uCamRot*normalize(vec3(n.x/uP00,n.y/uP11,-1.));
  gl_FragColor=vec4(textureCube(tSky,d).rgb*uBright,1.);
}
`;

// ------------------------------------------------------------------ star points (GPU instanced sky stars)
export const STARS_VERT = /* glsl */ `
attribute vec3 aCol; attribute float aSize;
uniform float uPx; uniform float uBright; uniform float uTime;
varying vec3 vC;
void main(){
  vec3 vd=mat3(viewMatrix)*position;
  vec4 cp=projectionMatrix*vec4(vd,1.);
  gl_Position=vec4(cp.xy,cp.w*.99999,cp.w);
  float tw=1.+.12*sin(uTime*(1.5+aSize*.9)+aSize*91.);
  gl_PointSize=max(1.,aSize*uPx);
  vC=aCol*tw*uBright;
}
`;
export const STARS_FRAG = /* glsl */ `
varying vec3 vC;
void main(){
  vec2 c=gl_PointCoord-.5; float d=dot(c,c)*4.;
  float a=exp(-d*3.5);
  gl_FragColor=vec4(vC*a,1.);
}
`;

export const DUST_VERT = /* glsl */ `
uniform vec3 uCenter; uniform float uSize; uniform float uPx; uniform float uAlpha;
varying float vA;
void main(){
  vec3 l=fract(position-uCenter/uSize)-.5;
  vec3 wp=uCenter+l*uSize;
  vec4 mv=viewMatrix*vec4(wp,1.);
  gl_Position=projectionMatrix*mv;
  float e=max(abs(l.x),max(abs(l.y),abs(l.z)));
  float dist=max(-mv.z,1e-6);
  vA=(1.-smoothstep(.32,.5,e))*smoothstep(0.,.08*uSize,dist)*uAlpha;
  gl_PointSize=clamp(uPx*uSize*.0016/dist,1.,3.5);
}
`;
export const DUST_FRAG = /* glsl */ `
varying float vA;
void main(){ vec2 c=gl_PointCoord-.5; float a=exp(-dot(c,c)*14.); gl_FragColor=vec4(vec3(.55,.65,.85)*a*vA,1.); }
`;

// ------------------------------------------------------------------ lit bodies
const LIGHTING = /* glsl */ `
uniform vec4 uLightPos[4]; uniform vec4 uLightCol[4]; uniform int uNL;
vec3 lighting(vec3 n, vec3 wp){
  vec3 s=vec3(.012,.014,.02);
  for(int i=0;i<4;i++){
    if(i>=uNL) break;
    vec3 L=uLightPos[i].xyz-wp; float d2=dot(L,L); L*=inversesqrt(max(d2,1e-12));
    float flux=uLightCol[i].a/max(d2,1e-8);
    float k=clamp(1.3*pow(flux,.3),0.,2.4);
    float nl=dot(n,L);
    float dif=clamp((nl+.1)/1.1,0.,1.);
    s+=uLightCol[i].rgb*k*dif;
  }
  return s;
}
`;

export const SPHERE_VERT = /* glsl */ `
attribute vec4 iPos; attribute vec4 iCol; attribute vec4 iMisc;
uniform float uMinAng;
varying vec3 vN; varying vec3 vWP; varying vec3 vObj; varying vec4 vCol; varying vec4 vMisc;
mat3 rotY(float a){ float c=cos(a); float s=sin(a); return mat3(c,0.,-s, 0.,1.,0., s,0.,c); }
void main(){
  vec3 c=iPos.xyz; float d=distance(cameraPosition,c);
  float R=max(iPos.w,d*uMinAng);
  vN=position; vWP=c+position*R;
  float tilt=.2+.5*fract(iMisc.x*.37); float ct=cos(tilt); float st=sin(tilt);
  vec3 q=vec3(position.x,position.y*ct+position.z*st,-position.y*st+position.z*ct);
  vObj=rotY(iMisc.y)*q;
  vCol=iCol; vMisc=iMisc;
  gl_Position=projectionMatrix*viewMatrix*vec4(vWP,1.);
}
`;
export const SPHERE_FRAG = /* glsl */ `
${NOISE}
${LIGHTING}
uniform float uTime; uniform int uOct;
varying vec3 vN; varying vec3 vWP; varying vec3 vObj; varying vec4 vCol; varying vec4 vMisc;
void main(){
  vec3 n=normalize(vN); vec3 v=normalize(cameraPosition-vWP); float ndv=max(dot(n,v),0.);
  int kind=int(vCol.a+.5); int sub=int(vMisc.z+.5);
  vec3 p=vObj; float sd=vMisc.x;
  if(kind==0){
    float gran=fbm3(p*7.+vec3(0.,0.,uTime*.07)+sd,uOct);
    float spots=fbm3(p*2.3+sd*3.,2);
    float limb=1.-.62*(1.-ndv);
    vec3 col=vCol.rgb*limb*(.78+.6*gran)*(1.-.4*smoothstep(.62,.76,spots));
    col=mix(col,vec3(1.),.18*pow(ndv,3.));
    gl_FragColor=vec4(col*vMisc.w,1.);
    return;
  }
  vec3 alb; vec3 atm=vec3(0.); float spec=0.;
  if(sub==0){
    float h=fbm3(p*3.+sd,uOct); float r=abs(vnoise3(p*9.+sd)-.5)*2.;
    alb=mix(vec3(.26,.19,.14),vec3(.64,.52,.4),h);
    alb*=.72+.5*vnoise3(p*22.);
    alb=mix(alb,alb*.55,smoothstep(.6,.9,r)*.6);
  } else if(sub==1){
    float w=fbm3(vec3(p.x*1.5,p.y*.5,p.z*1.5)*2.+sd,uOct);
    float b=.5+.5*sin(p.y*(9.+7.*fract(sd*1.7))+3.5*w);
    vec3 c1=mix(vec3(.82,.6,.38),vec3(.62,.5,.42),fract(sd*.77));
    vec3 c2=mix(vec3(.96,.88,.74),vec3(.88,.8,.7),fract(sd*.31));
    alb=mix(c1,c2,b);
    float storm=smoothstep(.66,.82,fbm3(p*vec3(5.,14.,5.)+sd,2));
    alb=mix(alb,vec3(.62,.3,.2),storm*.55);
    atm=vec3(.9,.7,.5)*.12;
  } else if(sub==2){
    alb=mix(vec3(.62,.82,.95),vec3(.32,.52,.85),fbm3(p*2.5+sd,uOct));
    float cr=1.-smoothstep(0.,.05,abs(vnoise3(p*7.+sd)-.5));
    alb=mix(alb,vec3(.92,.98,1.),cr*.5);
    atm=vec3(.4,.65,1.)*.25;
  } else {
    float land=fbm3(p*2.4+sd,uOct);
    float shore=smoothstep(.5,.54,land);
    vec3 oc=mix(vec3(.02,.08,.28),vec3(.05,.22,.5),fbm3(p*6.,2));
    vec3 ln=mix(vec3(.12,.3,.1),vec3(.46,.37,.22),smoothstep(.55,.75,land));
    alb=mix(oc,ln,shore);
    float ice=smoothstep(.78,.9,abs(p.y)+.08*(land-.5));
    alb=mix(alb,vec3(.92,.95,1.),ice);
    spec=(1.-shore)*(1.-ice);
    float cl=smoothstep(.5,.76,fbm3(p*3.2+vec3(uTime*.01,0.,0.)+sd*2.,uOct));
    alb=mix(alb,vec3(1.),cl*.85);
    spec*=1.-cl;
    atm=vec3(.25,.5,1.)*.55;
  }
  alb=mix(alb,alb*vCol.rgb*1.6,.5);
  vec3 lit=lighting(n,vWP);
  vec3 col=alb*lit;
  if(spec>0. && uNL>0){
    vec3 L=normalize(uLightPos[0].xyz-vWP); vec3 hv=normalize(L+v);
    col+=spec*pow(max(dot(n,hv),0.),70.)*uLightCol[0].rgb*.6;
  }
  float fres=pow(1.-ndv,3.);
  col+=atm*fres*(.25+.5*length(lit));
  gl_FragColor=vec4(col,1.);
}
`;

export const ROCK_VERT = /* glsl */ `
attribute vec4 iPos; attribute vec4 iCol; attribute vec4 iMisc;
uniform float uMinAng;
varying vec3 vWP; varying vec3 vObj; varying vec4 vCol;
vec3 rot(vec3 v, vec3 k, float a){ float c=cos(a); float s=sin(a); return v*c+cross(k,v)*s+k*dot(k,v)*(1.-c); }
void main(){
  vec3 c=iPos.xyz; float d=distance(cameraPosition,c);
  float R=max(iPos.w,d*uMinAng);
  float s=iMisc.x;
  vec3 axis=normalize(vec3(sin(s*12.9)+.2,cos(s*7.1)+1.3,sin(s*3.7)));
  vec3 sc=vec3(1.,.68+.3*fract(s*3.1),.78+.22*fract(s*5.3));
  vec3 lp=rot(position*sc,axis,iMisc.y);
  vWP=c+lp*R; vObj=position*3.+s; vCol=iCol;
  gl_Position=projectionMatrix*viewMatrix*vec4(vWP,1.);
}
`;
export const ROCK_FRAG = /* glsl */ `
${NOISE}
${LIGHTING}
varying vec3 vWP; varying vec3 vObj; varying vec4 vCol;
void main(){
  vec3 n=normalize(cross(dFdx(vWP),dFdy(vWP)));
  vec3 v=normalize(cameraPosition-vWP);
  if(dot(n,v)<0.) n=-n;
  float t=.65+.55*vnoise3(vObj*4.)*vnoise3(vObj*9.+3.);
  vec3 col=vCol.rgb*t*lighting(n,vWP);
  gl_FragColor=vec4(col,1.);
}
`;

// ------------------------------------------------------------------ glow sprites (star glare, comet coma, merger flash)
export const GLOW_VERT = /* glsl */ `
attribute vec4 gPos; attribute vec4 gCol; attribute vec2 gMisc;
uniform float uGlowAng;
varying vec2 vQ; varying vec4 vC; varying vec2 vM;
void main(){
  vec3 c=gPos.xyz; float d=distance(cameraPosition,c);
  float S=max(gPos.w,d*uGlowAng*gMisc.x);
  vec3 right=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 up=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  vec3 wp=c+(right*position.x+up*position.y)*S;
  vQ=position.xy; vC=gCol; vM=gMisc;
  gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}
`;
export const GLOW_FRAG = /* glsl */ `
varying vec2 vQ; varying vec4 vC; varying vec2 vM;
void main(){
  float r=length(vQ); if(r>1.) discard;
  float g=exp(-r*r*10.)*.55+.3/(1.+r*r*55.)*(1.-r);
  float core=exp(-r*r*140.)*1.8;
  float sp=vM.y*(exp(-abs(vQ.x)*55.)*exp(-abs(vQ.y)*3.5)+exp(-abs(vQ.y)*55.)*exp(-abs(vQ.x)*3.5))*.55;
  float a=(g+core+sp)*(1.-smoothstep(.75,1.,r));
  gl_FragColor=vec4(vC.rgb*a*vC.a,1.);
}
`;
export const FLASH_FRAG = /* glsl */ `
varying vec2 vQ; varying vec4 vC; varying vec2 vM;
void main(){
  float r=length(vQ); if(r>1.) discard;
  float age=vC.a;
  float ring=exp(-pow((r-age)*9.,2.))*(1.-age);
  float core=exp(-r*r*18.)*pow(1.-age,3.)*1.5;
  float a=ring*1.2+core;
  gl_FragColor=vec4(vC.rgb*a,1.);
}
`;

// ------------------------------------------------------------------ comet tails (fully GPU animated)
export const TAIL_VERT = /* glsl */ `
attribute vec4 aInfo; attribute vec3 aRnd;
uniform vec4 uC0[16]; uniform vec4 uC1[16]; uniform vec4 uC2[16];
uniform float uTime; uniform float uPx;
varying vec4 vC;
void main(){
  int s=int(aInfo.x+.5);
  vec4 c0=uC0[s]; vec4 c1=uC1[s]; vec4 c2=uC2[s];
  float act=c1.w;
  float speed=.10+.09*aInfo.y;
  float age=fract(uTime*speed+aInfo.z);
  bool dust=aInfo.w>.45;
  vec3 dir=c1.xyz; float L=c0.w*(dust?.7:1.);
  vec3 side=aRnd-dir*dot(aRnd,dir);
  float w=(dust?.17:.04)*age;
  vec3 p=c0.xyz+dir*(age*L)+side*(w*L)-c2.xyz*(dust?age*age*L*.32:0.);
  vec4 mv=viewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*mv;
  if(act<.01) gl_Position=vec4(2.,2.,2.,1.);
  float fade=pow(1.-age,1.6)*smoothstep(0.,.03,age);
  vec3 col=dust?vec3(1.,.82,.58):vec3(.45,.7,1.);
  vC=vec4(col,act*fade*(dust?.5:.65));
  float sw=c2.w*(.6+age*1.8)*(dust?1.4:1.);
  gl_PointSize=clamp(sw*uPx/max(-mv.z,1e-6),1.,44.);
}
`;
export const TAIL_FRAG = /* glsl */ `
varying vec4 vC;
void main(){ vec2 c=gl_PointCoord-.5; float a=exp(-dot(c,c)*16.); gl_FragColor=vec4(vC.rgb*a*vC.a,1.); }
`;

// ------------------------------------------------------------------ spacetime fabric
export const WELL = /* glsl */ `
uniform int uN; uniform vec4 uBody[32]; uniform float uEps[32]; uniform float uDepth; uniform float uPhi0;
float wellDepth(vec3 p){
  float phi=0.;
  for(int i=0;i<32;i++){
    if(i>=uN) break;
    vec3 d=p-uBody[i].xyz;
    float r2=dot(d,d)+uEps[i]*uEps[i];
    phi+=uBody[i].w*inversesqrt(r2);
  }
  return uDepth*log(1.+phi/uPhi0);
}
`;
export const GRID_VERT = /* glsl */ `
${WELL}
attribute float iLayer;
uniform float uHalf; uniform vec3 uCenter; uniform float uGap;
varying vec3 vP; varying float vD; varying vec2 vQ; varying float vL;
void main(){
  vec3 p=vec3(position.x*uHalf+uCenter.x, iLayer*uGap, position.z*uHalf+uCenter.z);
  float dep=wellDepth(p);
  p.y-=dep;
  vP=p; vD=dep; vQ=position.xz; vL=iLayer;
  gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
}
`;
export const GRID_FRAG = /* glsl */ `
uniform float uSpacing; uniform float uDepth; uniform float uAlpha;
varying vec3 vP; varying float vD; varying vec2 vQ; varying float vL;
float gridLine(vec2 c){
  vec2 fw=fwidth(c);
  vec2 g=abs(fract(c-.5)-.5)/max(fw,vec2(1e-5));
  float l=1.-min(min(g.x,g.y),1.);
  return l*(1.-smoothstep(.25,.6,max(fw.x,fw.y)));
}
void main(){
  vec2 c=vP.xz/uSpacing;
  float fine=gridLine(c);
  float major=gridLine(c/5.);
  float edge=1.-smoothstep(.55,1.,length(vQ));
  float t=clamp(vD/(uDepth*3.2),0.,1.);
  vec3 col=mix(vec3(.12,.42,1.),vec3(1.,.5,.16),pow(t,.8));
  col=mix(col,vec3(.8,.9,1.),major*.35);
  float layerFade=vL==0.?1.:.45;
  float a=(fine*.5+major*.6)*edge*uAlpha*layerFade*(.6+.9*t);
  gl_FragColor=vec4(col*a,1.);
}
`;
export const MARK_VERT = /* glsl */ `
${WELL}
attribute vec4 aCol; attribute float aKind;
uniform float uPx;
varying vec4 vC; varying float vK;
void main(){
  vec3 p=position;
  p.y=-wellDepth(vec3(p.x,0.,p.z));
  vec4 mv=viewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*mv;
  gl_PointSize=clamp(aCol.a*2.*uPx/max(-mv.z,1e-6),7.,64.);
  vC=aCol; vK=aKind;
}
`;
export const MARK_FRAG = /* glsl */ `
varying vec4 vC; varying float vK;
void main(){
  vec2 c=gl_PointCoord-.5; float r=length(c)*2.; if(r>1.) discard;
  if(vK>3.5){
    float ring=smoothstep(.6,.8,r)*(1.-smoothstep(.9,1.,r));
    vec3 col=mix(vec3(0.),vec3(1.,.7,.35),ring);
    gl_FragColor=vec4(col,1.);
  } else {
    float rim=smoothstep(.55,1.,r);
    vec3 col=vC.rgb*(.7+.6*(1.-r))+rim*.25;
    gl_FragColor=vec4(col,1.-smoothstep(.9,1.,r));
  }
}
`;

// ------------------------------------------------------------------ vertex-coloured lines (orbit paths, velocity vectors)
export const LINE_VERT = /* glsl */ `
attribute vec4 aCol; varying vec4 vC;
void main(){ vC=aCol; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }
`;
export const LINE_FRAG = /* glsl */ `
varying vec4 vC; void main(){ gl_FragColor=vec4(vC.rgb*vC.a,1.); }
`;

// ------------------------------------------------------------------ gravitational influence shells
export const SHELL_VERT = /* glsl */ `
attribute vec4 iPos; attribute vec4 iCol;
varying vec3 vN; varying vec3 vWP; varying vec4 vC;
void main(){
  vN=position; vWP=iPos.xyz+position*iPos.w; vC=iCol;
  gl_Position=projectionMatrix*viewMatrix*vec4(vWP,1.);
}
`;
export const SHELL_FRAG = /* glsl */ `
varying vec3 vN; varying vec3 vWP; varying vec4 vC;
void main(){
  vec3 v=normalize(cameraPosition-vWP);
  float f=pow(1.-abs(dot(normalize(vN),v)),2.4);
  gl_FragColor=vec4(vC.rgb*(f*.55+.025)*vC.a,1.);
}
`;

// ------------------------------------------------------------------ black hole (Schwarzschild null-geodesic integration)
export const BH_VERT = /* glsl */ `
uniform vec3 uBhPos; uniform float uHalf; uniform float uFull;
varying vec2 vQ;
void main(){
  vQ=position.xy;
  if(uFull>.5){ gl_Position=vec4(position.xy,0.,1.); return; }
  vec3 right=vec3(viewMatrix[0][0],viewMatrix[1][0],viewMatrix[2][0]);
  vec3 up=vec3(viewMatrix[0][1],viewMatrix[1][1],viewMatrix[2][1]);
  vec3 wp=uBhPos+(right*position.x+up*position.y)*uHalf;
  gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}
`;

export const BH_FRAG = /* glsl */ `
${NOISE}
#define PI 3.14159265
uniform vec3 uBhPos; uniform float uRs; uniform mat3 uCamRot; uniform float uP00; uniform float uP11; uniform vec2 uRes;
uniform sampler2D tScene; uniform sampler2D tDepth; uniform samplerCube tSky; uniform float uNear; uniform float uFar;
uniform float uTime; uniform vec3 uAxis; uniform vec3 uEx; uniform vec3 uEy;
uniform float uDiskOut; uniform float uTemp; uniform float uBoost; uniform float uBcut; uniform float uEdgeB;
uniform int uSteps; uniform float uStepK; uniform int uOct; uniform float uHaze;

float pnoise(vec2 p,float per){
  vec2 i=floor(p); vec2 f=fract(p); f=f*f*(3.-2.*f);
  float y0=mod(i.y,per); float y1=mod(i.y+1.,per);
  float a=hash12(vec2(i.x,y0)); float b=hash12(vec2(i.x+1.,y0));
  float c=hash12(vec2(i.x,y1)); float d=hash12(vec2(i.x+1.,y1));
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
}
// differential-rotation turbulence; two time phases are cross-faded so shear never winds up indefinitely
float diskTurb(float rho,float a01,float t){
  float om=1.15*pow(rho,-1.5);
  float cyc=22.;
  float t1=mod(t,cyc); float t2=mod(t+cyc*.5,cyc);
  float w1=sin(PI*t1/cyc); w1*=w1; float w2=1.-w1;
  float s1=om*t1/(2.*PI); float s2=om*t2/(2.*PI);
  float v=0.; float amp=.5; float nrm=0.; float per=14.; float rf=2.2;
  for(int k=0;k<4;k++){
    if(k>=uOct) break;
    float n1=pnoise(vec2(rho*rf+float(k)*3.7,fract(a01-s1)*per),per);
    float n2=pnoise(vec2(rho*rf+float(k)*3.7+17.,fract(a01-s2)*per),per);
    v+=amp*(w1*n1+w2*n2); nrm+=amp; amp*=.5; per*=2.; rf*=2.;
  }
  return v/nrm;
}

void main(){
  vec2 uv=gl_FragCoord.xy/uRes; vec2 nd=uv*2.-1.;
  vec3 dv=normalize(vec3(nd.x/uP00,nd.y/uP11,-1.));
  vec3 d=uCamRot*dv;
  vec3 pos=(cameraPosition-uBhPos)/uRs; float r0=length(pos);
  // objects in front of the hole simply occlude it
  float dep=texture2D(tDepth,uv).x;
  if(dep<1.){
    float vz=(uNear*uFar)/((uFar-uNear)*dep-uFar);
    float t=vz/dv.z;
    if(t<(r0-1.5)*uRs){ gl_FragColor=vec4(0.); return; }
  }
  vec3 e1=pos/r0; float cd=dot(d,e1);
  vec3 tv=d-cd*e1; float tl=length(tv); float b=r0*tl;
  vec3 e2;
  if(tl>1e-4) e2=tv/tl; else e2=normalize(cross(e1,abs(e1.y)<.9?vec3(0.,1.,0.):vec3(1.,0.,0.)));

  float wS=1.-smoothstep(.8*uBcut,uBcut,b);
  vec3 dOut=d; vec3 dcol=vec3(0.); float T=1.;

  if(wS>0.){
    float u=1./r0;
    float du=sqrt(max(1./(b*b)-u*u*(1.-u),0.)); if(cd>=0.) du=-du;
    float phi=0.; vec3 pPrev=pos; float sPrev=dot(pos,uAxis);
    float rEsc=max(r0,uBcut)*1.25;
    bool esc=false; bool cap=false;
    for(int i=0;i<200;i++){
      if(i>=uSteps) break;
      float q=du/u;
      float dphi=uStepK/sqrt(1.+q*q);
      float rcur=1./u;
      dphi*=clamp((rcur-.9)*.5,.3,1.);
      du+=(-u+1.5*u*u)*.5*dphi; u+=du*dphi; du+=(-u+1.5*u*u)*.5*dphi; phi+=dphi;
      if(u>=1.){ cap=true; break; }
      float rn=1./u;
      float cp=cos(phi); float sp=sin(phi);
      vec3 rv=cp*e1+sp*e2;
      vec3 p=rv*rn;
      float s=dot(p,uAxis);
      float ds=dphi*rn*sqrt(1.+q*q);
      // hot corona / vertical disk structure integrated along the bent ray
      float rp=length(p-uAxis*s);
      float haze=exp(-abs(s)/(.07+.045*rp))*smoothstep(2.7,3.6,rp)*(1.-smoothstep(uDiskOut*.45,uDiskOut*1.05,rp))*pow(3./max(rp,3.),1.4);
      dcol+=T*vec3(1.,.5,.18)*haze*ds*uHaze*uBoost*.22;
      float rg=exp(-pow((rn-1.5)*7.,2.));
      dcol+=T*vec3(1.,.84,.6)*rg*ds*.05*uHaze*uBoost;
      // equatorial disk crossing
      if(s*sPrev<0.){
        float tc=sPrev/(sPrev-s); vec3 pc=mix(pPrev,p,tc);
        vec3 pp=pc-uAxis*dot(pc,uAxis); float rho=length(pp);
        if(rho>3. && rho<uDiskOut){
          vec3 rad=pp/rho;
          float ang=atan(dot(rad,uEy),dot(rad,uEx));
          float a01=fract(ang/(2.*PI)+1.);
          float dr=-du/(u*u); vec3 tg=-sp*e1+cp*e2;
          vec3 kt=normalize(dr*rv+rn*tg);
          vec3 vdir=cross(uAxis,rad);
          float beta=min(sqrt(.5/max(rho-1.,.05)),.72);
          float gam=inversesqrt(1.-beta*beta);
          float gD=1./(gam*(1.+beta*dot(vdir,kt)));
          float gG=sqrt(max(1.-1./rho,.05));
          float g=gD*gG;
          float tn=pow(3./rho,.75);
          float edge=smoothstep(3.,3.6,rho)*(1.-smoothstep(uDiskOut*.5,uDiskOut,rho));
          float tb=diskTurb(rho,a01,uTime);
          float ring=.75+.5*vnoise3(vec3(rho*5.,2.,1.));
          float Tv=(1100.+8300.*tn*uTemp)*g;
          float I=(1.9*pow(tn,2.3)*(.25+1.3*tb)*ring+.05)*pow(g,3.2)*uBoost;
          vec3 em=bbColor(Tv)*I;
          float al=clamp((.5+.6*tb)*edge,0.,.97);
          dcol+=T*al*em; T*=(1.-al);
          if(T<.02) break;
        }
      }
      pPrev=p; sPrev=s;
      if(u<1./rEsc && du<0.){ esc=true; break; }
    }
    if(!cap && !esc && u<.55) esc=true;
    if(esc){
      float rr=1./u; float dr=-du/(u*u);
      vec3 rv=cos(phi)*e1+sin(phi)*e2; vec3 tg=-sin(phi)*e1+cos(phi)*e2;
      dOut=normalize(dr*rv+rr*tg);
    } else { T=0.; }
  }
  if(wS<1.){
    float s=sqrt(max(0.,1.-b*b/(r0*r0)));
    float defl=((cd<0.)?(1.+s):(1.-s))/max(b,1e-3);
    defl*=1.-smoothstep(.6*uEdgeB,uEdgeB,b);
    defl=min(defl,.9);
    vec3 pb=normalize(-e1+cd*d);
    vec3 dWeak=normalize(d*cos(defl)+pb*sin(defl));
    dOut=(wS>0.)?normalize(mix(dWeak,dOut,wS)):dWeak;
  }

  // background: lensed scene colour where it exists on screen, baked sky elsewhere
  vec3 bg; bool got=false;
  vec3 dv2=dOut*uCamRot;
  if(dv2.z<-1e-3){
    vec2 n2=vec2(dv2.x/(-dv2.z)*uP00,dv2.y/(-dv2.z)*uP11);
    if(abs(n2.x)<.998 && abs(n2.y)<.998){
      vec2 uv2=n2*.5+.5;
      float dp=texture2D(tDepth,uv2).x;
      float vz2=(uNear*uFar)/((uFar-uNear)*dp-uFar);
      float t2=vz2/dv2.z;
      if(dp>=.99999 || t2>r0*uRs){ bg=texture2D(tScene,uv2).rgb; got=true; }
    }
  }
  if(!got) bg=textureLod(tSky,dOut,0.5).rgb;
  gl_FragColor=vec4(dcol+T*bg,1.);
}
`;

// ------------------------------------------------------------------ post processing
export const BRIGHT_FRAG = /* glsl */ `
uniform sampler2D tA; uniform sampler2D tBH; uniform vec2 uTexel; uniform float uThr;
varying vec2 vUv;
vec3 comb(vec2 uv){ vec4 b=texture2D(tBH,uv); return b.rgb+texture2D(tA,uv).rgb*(1.-b.a); }
void main(){
  vec3 c=comb(vUv+uTexel*vec2(-1.,-1.))+comb(vUv+uTexel*vec2(1.,-1.))+comb(vUv+uTexel*vec2(-1.,1.))+comb(vUv+uTexel*vec2(1.,1.));
  c*=.25; c=min(c,vec3(10.));
  float l=max(c.r,max(c.g,c.b));
  c*=max(l-uThr,0.)/max(l,1e-4);
  gl_FragColor=vec4(c,1.);
}
`;
export const BLUR_FRAG = /* glsl */ `
uniform sampler2D tIn; uniform vec2 uDir; varying vec2 vUv;
void main(){
  vec3 c=texture2D(tIn,vUv).rgb*.227027;
  c+=(texture2D(tIn,vUv+uDir*1.3846).rgb+texture2D(tIn,vUv-uDir*1.3846).rgb)*.3162162;
  c+=(texture2D(tIn,vUv+uDir*3.2308).rgb+texture2D(tIn,vUv-uDir*3.2308).rgb)*.0702703;
  gl_FragColor=vec4(c,1.);
}
`;
export const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tA; uniform sampler2D tBH; uniform sampler2D tBloom;
uniform float uBloom; uniform float uExposure; uniform float uVig;
varying vec2 vUv;
vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
void main(){
  vec4 b=texture2D(tBH,vUv);
  vec3 c=b.rgb+texture2D(tA,vUv).rgb*(1.-b.a);
  c+=texture2D(tBloom,vUv).rgb*uBloom;
  vec2 q=vUv-.5; c*=1.-uVig*dot(q,q)*1.4;
  c=aces(c*uExposure);
  c=pow(c,vec3(1./2.2));
  c+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/255.;
  gl_FragColor=vec4(c,1.);
}
`;
