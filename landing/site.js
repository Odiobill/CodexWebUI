const guide = document.querySelector(".guide")
const instructions = [...guide.querySelectorAll("p")]
const choices = document.createElement("div")
choices.className = "choices"
choices.setAttribute("role", "group")
choices.setAttribute("aria-label", "Device or browser")
instructions[0].before(choices)

function select(index) {
  instructions.forEach((text, i) => {
    text.hidden = i !== index
    choices.children[i].setAttribute("aria-pressed", String(i === index))
  })
}

instructions.forEach((text, index) => {
  const button = document.createElement("button")
  button.textContent = text.querySelector("strong").textContent
  button.addEventListener("click", () => select(index))
  choices.append(button)
})
select(0)

let context
let recording
let source
let requestId = 0

async function loadRecording() {
  const response = await fetch("boop.wav")
  if (!response.ok) throw new Error("Recording unavailable")
  return context.decodeAudioData(await response.arrayBuffer())
}

async function play(button) {
  const id = ++requestId
  document.querySelectorAll("[role=status]").forEach(region => { region.textContent = "" })
  try {
    source?.stop()
    source = undefined
    context ??= new AudioContext()
    await context.resume()
    if (id !== requestId) return
    recording ??= loadRecording()
    const buffer = await recording
    if (id !== requestId) return

    source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    source.start()
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      button.animate([{ transform: "scale(1)" }, { transform: "rotate(-5deg) scale(1.12)" },
        { transform: "scale(1)" }], 400)
    }
  } catch {
    if (id !== requestId) return
    recording = undefined
    button.closest(".hero, #sound").querySelector("[role=status]").textContent =
      "Boop couldn’t play. Check your sound settings and try again."
  }
}

for (const button of document.querySelectorAll(".play")) {
  button.hidden = false
  button.addEventListener("click", () => play(button))
}
