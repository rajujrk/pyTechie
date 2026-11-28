"""PyTechie matplotlib backend.

Activated for Run configurations via MPLBACKEND=module://pytechie_mpl_backend. plt.show() renders
each open figure to a PNG in $PYTECHIE_PLOT_DIR; the IDE watches that folder and shows the images in
its Plots tool window. Files are written to a temp name and atomically renamed so a partially written
image is never read.
"""
import itertools
import os
import time

from matplotlib._pylab_helpers import Gcf
from matplotlib.backend_bases import FigureManagerBase, _Backend
from matplotlib.backends.backend_agg import FigureCanvasAgg

_counter = itertools.count()


def _emit(figure):
    target = os.environ.get("PYTECHIE_PLOT_DIR")
    if not target:
        return
    os.makedirs(target, exist_ok=True)
    final = os.path.join(target, f"{time.time_ns()}-{os.getpid()}-{next(_counter)}.png")
    tmp = final + ".tmp"
    figure.savefig(tmp, format="png", dpi=110, bbox_inches="tight")
    os.replace(tmp, final)


class FigureManagerPyTechie(FigureManagerBase):
    def show(self):
        _emit(self.canvas.figure)


@_Backend.export
class _BackendPyTechie(_Backend):
    FigureCanvas = FigureCanvasAgg
    FigureManager = FigureManagerPyTechie

    @staticmethod
    def show(*args, **kwargs):
        for manager in Gcf.get_all_fig_managers():
            _emit(manager.canvas.figure)
        Gcf.destroy_all()
