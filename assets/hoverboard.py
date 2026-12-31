"""Build the Kestrel. Run blender -b --factory-startup -P assets/hoverboard.py.
Coordinates are in game metres (Y up, -Z forward). The four moving jets and trim ports live in scene.ts.
"""
from pathlib import Path
from math import cos, sin, tau, copysign
import bpy
import bmesh
from mathutils import Vector as V

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
X, Y, Z = V((1,0,0)), V((0,1,0)), V((0,0,1))
parts = {}

def finish(name, color, metal=0, rough=.44, glow=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    rgb = [v/255 for v in bytes.fromhex(color)]
    rgba = [((v+.055)/1.055)**2.4 if v>.04 else v/12.92 for v in rgb] + [1]
    mat.diffuse_color = rgba
    for key, value in [('Base Color',rgba), ('Metallic',metal), ('Roughness',rough),
                       ('Emission Color',rgba), ('Emission Strength',glow)]:
        shader.inputs[key].default_value = value
    return mat

ink = finish('Midnight neoprene', '142136')
slate = finish('Storm textile', '35506A')
ember = finish('Vermilion', 'F3471C', .08)
sun = finish('Marigold', 'FFAA22', .15)
bone = finish('Porcelain enamel', 'FFF1CB', .16, .32)
alloy = finish('Titanium', '728395', .55, .3)
glass = finish('Petrol glass', '105771', .36, .16)
ice = finish('Arc light', '47F9FA', .1, .3, 1.9)

def group(name):
    obj = bpy.data.objects.new(name,None)
    scene.collection.objects.link(obj)
    return obj

def loft(material, rings):
    """Skin closed cross-sections. Batch disconnected shells into one mesh per finish."""
    verts, faces = parts.setdefault((parent,material), ([],[]))
    n = len(rings[0])
    start = len(verts)
    for ring in rings:
        verts.extend((p.x,-p.z,p.y) for p in ring)
    last = len(verts)-n
    for j in range(start,last,n):
        for k in range(n):
            a, b = j+k, j+(k+1)%n
            faces.append((a,b,b+n,a+n))
    faces.append(tuple(reversed(range(start,start+n))))
    faces.append(tuple(range(last,last+n)))

def power(x, p):
    return copysign(abs(x)**p,x)

def shell(mat, sections, u=X, v=Z, p=.72, n=16):
    outline = [(power(cos(tau*i/n),p), power(sin(tau*i/n),p)) for i in range(n)]
    loft(mat, [[V(center)+u*(w*x)+v*(d*z) for x,z in outline] for center,w,d in sections])

def panel(mat, center, size, u=X,v=Z,up=Y, edge=.016):
    w,h,d = [s*.5 for s in size]
    r = min(w*.47,h*.78,d*.47,edge)
    shell(mat, [(V(center)+up*y, w-cut,d-cut) for y,cut in
                [(-h,r),(r-h,0),(h-r,0),(h,r)]],u,v,.24)

def tube(mat,a,b,profile,ratio=1,p=.86):
    a,b = V(a), V(b)
    axis = (b-a).normalized()
    u = axis.cross(Z if abs(axis.z)<.9 else X).normalized()
    v = axis.cross(u)
    shell(mat, [(a.lerp(b,t),r,r*ratio) for t,r in profile],u,v,p,12)

def band(mat,a,b,l,h,r,ratio=1):
    tube(mat,a,b,[(l,r*.92),(l+(h-l)*.17,r),(h-(h-l)*.17,r),(h,r*.92)],ratio)

def frame(angle):
    return X*cos(angle)+Z*sin(angle), Z*cos(angle)-X*sin(angle)

parent = group('Board')
# A kicked nose, pinched waist, split tail and separate battery keel.
def hull(mat, sections):
    shell(mat, [((0,y,z),w,h) for z,y,w,h in sections],X,Y,.34)
hull(ink,[(-1.50,.09,.06,.018),(-1.34,.023,.31,.068),(-1.04,-.03,.42,.096),
          (-.65,-.043,.415,.105),(0,-.06,.36,.117),(.76,-.05,.414,.11),
          (1.18,-.026,.415,.094),(1.39,.004,.26,.052)])
hull(bone,[(-1.535,.131,.055,.015),(-1.38,.096,.305,.046),(-1.10,.052,.435,.050),
           (-.72,.047,.442,.052),(-.23,.045,.37,.052),(.29,.045,.37,.052),
           (.81,.045,.439,.052),(1.17,.057,.425,.055),(1.415,.069,.245,.034)])
# Keep the keel inside the sweep of the four lift bells.
hull(slate,[(-1.18,-.106,.13,.035),(-.8,-.14,.224,.087),(.54,-.16,.25,.104),
            (.91,-.153,.211,.098),(1.04,-.14,.19,.088),(1.27,-.078,.149,.066)])
for i in range(3):
    panel(ink,(0,-.074+i*.036,1.274),(.224,.023,.044),edge=.008)
for s in [-1,1]:
    panel(ember,(s*.368,-.039,.014),(.088,.125,1.65))
    panel(ice,(s*.411,-.044,.014),(.014,.025,1.47))
    for end in [-1,1]:
        z = end*.99
        panel(slate,(s*.428,-.074,z),(.258,.13,.485),edge=.036)
        panel(ember,(s*.428,.023,z),(.249,.132,.524),edge=.045)
        panel(sun,(s*.428,.09,z),(.15,.028,.342))
        for i in [-1,0,1]:
            panel(ink,(s*.428,.109,z+i*.078),(.108,.015,.034))
        # Lateral trunnion for the swivel hub centred at x = ±.74.
        a,b = (s*.505,-.105,z),(s*.675,-.105,z)
        tube(alloy,a,b,[(0,.088),(.28,.088),(.43,.047),(.62,.035),(1,.035)],p=1)
        band(ink,a,b,.32,.46,.061)
        band(sun,a,b,.47,.55,.044)
    # Raised tail fins and luminous trailing edges.
    shell(ember,[((s*x,y,z),w,h) for x,y,z,w,h in [
        (.27,.09,.77,.038,.018),(.262,.119,1.08,.067,.052),
        (.216,.149,1.38,.064,.061),(.194,.176,1.493,.053,.029)]],X,Y,.35)
    panel(ice,(s*.194,.176,1.497),(.086,.032,.018))
    panel(slate,(s*.239,.098,.015),(.036,.017,1.42))
panel(ink,(0,.098,.02),(.424,.032,1.69))
for i in range(7):
    panel(slate,(0,.117,-.24+i*.084),(.35,.011,.045))
panel(ember,(0,.102,1.115),(.224,.055,.48))
for i in range(4):
    panel(ink,(0,.131,.975+i*.088),(.16,.014,.042))
panel(sun,(0,.109,-1.092),(.18,.037,.41))

parent = group('Rider')
# Feet and knee guards follow the two different binding angles.
legs = [((-.158,.944,-.184),(-.236,.592,-.509),(-.099,.272,-.515),.88),
        ((.047,.947,.095),(.276,.583,.275),(.112,.272,.547),1.74)]
for hip,knee,ankle,angle in legs:
    u,v = frame(angle)
    base = V(ankle)-v*.046
    shell(ink, [(base+Y*(y-.272),w,d) for y,w,d in
        [(.116,.097,.184),(.132,.113,.21),(.168,.112,.21),(.182,.103,.193)]],u,v,.49)
    shell(bone, [(base+Y*(y-.272)+v*shift,w,d) for y,w,d,shift in
        [(.164,.106,.20,0),(.202,.109,.198,0),(.244,.105,.174,.015),
         (.274,.093,.119,.047),(.342,.10,.107,.048)]],u,v,.55)
    panel(ember,base-v*.071+Y*(-.025),(.209,.038,.063),u,v)
    panel(alloy,base+v*.147-Y*.05,(.143,.092,.048),u,v)
    tube(ink,hip,knee,[(-.13,.086),(.04,.142),(.34,.148),(.74,.119),(.97,.108),(1.15,.064)])
    band(slate,hip,knee,.25,.61,.149,.94)
    band(ink,hip,knee,.49,.57,.156)
    tube(slate,knee,ankle,[(-.17,.064),(.02,.115),(.34,.12),(.72,.094),(1,.082)])
    band(ink,knee,ankle,.56,.94,.113)
    band(sun,knee,ankle,.69,.79,.117)
    band(ember,knee,ankle,.86,.96,.115)
    shell(bone,[(V(knee)-v*.07+Y*h,w,d) for h,w,d in
        [(-.124,.065,.034),(-.033,.106,.077),(.059,.109,.078),(.115,.067,.039)]],u,v,.62)

# Torso twists from the hips toward the direction of travel.
u,v = frame(.39)
shell(ink,[((-.05,.82,-.04),.131,.104),((-.054,.921,-.035),.231,.159),
           ((-.046,1.056,-.052),.194,.133),((-.017,1.265,-.094),.176,.132)],u,v)
panel(alloy,(-.049,1.018,-.045),(.422,.07,.299),u,v)
shell(ember,[((-.044,1.048,-.054),.205,.157),((-.043,1.111,-.063),.217,.166),
             ((-.033,1.19,-.085),.19,.144),((-.01,1.351,-.14),.251,.165),
             ((0,1.475,-.17),.264,.146),((0,1.53,-.175),.137,.117)],u,v)
band(ink,(0,1.46,-.17),(0,1.68,-.191),0,1,.115)
band(sun,(0,1.477,-.17),(0,1.585,-.186),.08,.86,.166)
# Rigid life-support cassette, recessed center, ceramic side cheeks.
pack = V((-.016,1.321,-.124))+v*.166
up = Y*.973-v*.231
out = v*.973+Y*.231
def packpart(mat,x,y,z,size):
    panel(mat,pack+u*x+up*y+out*z,size,u,out,up,.029)
packpart(ink,0,0,0,(.338,.428,.16))
packpart(bone,0,.009,.068,(.307,.385,.106))
packpart(slate,0,.02,.121,(.179,.291,.044))
packpart(ink,0,.03,.146,(.127,.213,.02))
packpart(ice,0,.046,.159,(.049,.139,.011))
packpart(ember,0,-.151,.125,(.16,.041,.017))
for s in [-1,1]:
    packpart(sun,s*.147,.095,.084,(.041,.16,.076))
    packpart(alloy,s*.149,-.106,.074,(.039,.102,.062))

arms = [((-.233,1.425,-.271),(-.479,1.262,-.439),(-.586,1.192,-.736)),
        ((.226,1.429,-.073),(.468,1.242,.123),(.681,1.096,-.018))]
for shoulder,elbow,wrist in arms:
    tube(ember,shoulder,elbow,[(-.23,.067),(-.04,.121),(.32,.117),(.72,.09),(1.05,.08)])
    band(bone,shoulder,elbow,-.06,.32,.13)
    band(sun,shoulder,elbow,.43,.55,.116)
    band(ink,shoulder,elbow,.86,1.17,.093)
    tube(slate,elbow,wrist,[(0,.067),(.22,.099),(.69,.079),(1,.064)])
    band(ember,elbow,wrist,.21,.69,.101,.92)
    band(bone,elbow,wrist,.70,.87,.084)
    band(ink,elbow,wrist,.86,1.04,.078)
    hand = V(wrist)+(V(wrist)-V(elbow)).normalized()*.137-Y*.048
    tube(ink,wrist,hand,[(-.12,.045),(.24,.071),(.73,.067),(1,.04)])
    band(alloy,wrist,hand,.26,.55,.073)
    band(ink,V(wrist)-Z*.045,hand-Z*.061,.14,.66,.034)

# Full-face racing helmet with a smoked wrap visor and illuminated rear seam.
u,v = frame(.102)
head = V((.015,1.749,-.227))
def helmet(mat, profile):
    shell(mat,[(head+Y*h+v*shift,w,d) for h,w,d,shift in profile],u,v,.82,24)
helmet(ink,[(-.183,.101,.137,0),(-.137,.166,.19,0),(-.046,.179,.198,0),(.11,.151,.169,0)])
helmet(glass,[(-.103,.121,.139,-.067),(-.072,.175,.176,-.058),(.031,.188,.19,-.057),(.083,.164,.17,-.044)])
helmet(bone,[(-.093,.149,.104,.091),(-.044,.181,.13,.08),(.045,.194,.151,.064),
              (.082,.19,.217,-.008),(.139,.161,.179,0),(.179,.106,.13,0),(.196,.044,.063,0)])
helmet(ember,[(-.178,.116,.16,-.019),(-.138,.169,.216,-.021),(-.092,.181,.203,-.018)])
for s in [-1,1]:
    a,b=head+u*s*.155,head+u*s*.211
    band(ink,a,b,.02,.91,.084)
    band(sun,a,b,.87,1,.059)
panel(ink,head+v*.205,(.222,.071,.035),u,v)
panel(ice,head+v*.224,(.168,.024,.012),u,v)

for (owner,mat), (verts,faces) in parts.items():
    mesh = bpy.data.meshes.new(owner.name+' '+mat.name)
    mesh.from_pydata(verts, [], faces)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces))
    for face in bm.faces:
        face.smooth = True
    for edge in bm.edges:
        edge.smooth = edge.calc_face_angle(0)<.83
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(mesh.name,mesh)
    obj.parent = owner
    scene.collection.objects.link(obj)

target = Path(__file__).resolve().parents[1]/'public/models/hoverboard.glb'
target.parent.mkdir(exist_ok=True,parents=True)
bpy.ops.export_scene.gltf(filepath=str(target),export_format='GLB',export_yup=True)
