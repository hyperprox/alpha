# Ollama

The Ollama plug-in looks after the model server you run yourself. It uses the Ollama already saved on the AI page (or
installed from the Catalogue), so there is nothing to set up: open **Plug-ins, Ollama**. The page is admin only; the
card on the Plug-ins page shows only counts and model names.

**What it shows**
- **Model shelf.** One tile per installed model with its size, family, parameter count and quantisation. A glowing ring
  marks the models loaded in memory now, with how much of each is on the GPU and how much on the CPU, and when it
  unloads.
- **Speed gauge.** *Speed test* on a tile runs a short prompt and shows tokens per second. The last result is kept
  and shown with its date. The test loads the model if it is not loaded, which can push another one out of memory.
- **Health.** Ollama's version, whether a newer release is out, the disk the models use, and the memory and GPU of the
  container it runs in.
- **Who is using it.** The HyperProx assistant and Open WebUI, whether each is connected to this Ollama, and
  whether the model the assistant uses is loaded now. Ollama does not report when a client last asked, so "last
  use" says it is not recorded.
- **Models that fit.** A short fixed list of well-known open models, weighed against the container's memory and any shared GPU
  (fits the GPU, fits in memory, a tight fit, too big). Press **Pull** on one, or type any model name.

**What you can do.** Pull a model (with a progress bar, and Stop), delete one, unload one from memory, and restart
the Ollama service. Each is confirmed first, in words that say what will happen, written to the audit log before it
runs, and read back afterwards. API tokens cannot do any of it. HyperProx does not set Ollama's default keep-alive:
Ollama takes that only from its environment, not through its API.

**Problems, each with its fix**
- *Ollama is not responding*: **Restart Ollama** restarts the `ollama` service in its container (when HyperProx can
  tell which container that is and it runs as a service).
- *Running on CPU only*: explained, with a link to the Guests page where a container takes a GPU. HyperProx never changes
  a guest's GPU settings from this page.
- *A model is too big for the memory*: suggests a smaller quantisation, and a **Pull** of a smaller model of the same family that fits.
- A failed pull offers **Try again**.
- *A newer Ollama is out*: **Update to <version>** updates it from here, as one app on the Updates page's own machinery: a snapshot of its container first (and a plain statement when none is possible), a confirmation, a live job, a check afterwards that the program, the service and its API are on the new version and every model still lists, and a one-click **roll back** to the snapshot if the check fails. Models are not touched. See [Updating one app](../updates.md#updating-one-app).

## Updates card and changelog

Ollama's update is also on the Updates card at the top of the page, with the release notes between your version and the newest, breaking changes highlighted.
