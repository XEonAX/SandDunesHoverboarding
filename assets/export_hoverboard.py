"""Export the open hoverboard Blender scene to the model used by the game."""

from pathlib import Path

import bpy

roots = [bpy.context.scene.objects.get(name) for name in ("Board", "Rider")]
if any(root is None for root in roots):
    raise RuntimeError("The scene must contain the Board and Rider groups.")

bpy.ops.object.select_all(action="DESELECT")
for root in roots:
    root.select_set(True)
    for part in root.children_recursive:
        part.select_set(True)

target = Path(__file__).resolve().parents[1] / "public/models/hoverboard.glb"
target.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(target),
    export_format="GLB",
    export_yup=True,
    use_selection=True,
)
