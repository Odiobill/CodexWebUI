import { useEffect, useRef, useState } from "react"
import { Camera, Plus, X } from "lucide-react"
import { imageTypes } from "../shared/api"

export type AttachmentProps = {
  files: File[]
  onChange(files: File[]): void
  disabled?: boolean
}

function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  return <img src={url} alt={file.name || "Image preview"} />
}

export function Previews({ files, onChange, disabled }: AttachmentProps) {
  if (!files.length) return null
  return <div className="row previews">{files.map((file, index) =>
    <div key={index}>
      <Preview file={file} />
      <button aria-label={"Remove " + file.name} disabled={disabled}
        onClick={() => onChange(files.filter((_, i) => i !== index))}><X size={15} /></button>
    </div>)}</div>
}

export function Attachments({ files, onChange, disabled }: AttachmentProps) {
  const gallery = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  function pick(input: HTMLInputElement) {
    if (input.files?.length) onChange([...files, ...input.files])
    input.value = ""
  }
  return <>
    <button className="ico" aria-label="Attach image" title="Attach image" disabled={disabled}
      onClick={() => gallery.current?.click()}><Plus size={21} /></button>
    <input type="file" hidden ref={gallery} multiple accept={imageTypes.join(",")} aria-label="Choose images"
      onChange={event => pick(event.currentTarget)} />
    <button className="ico camera" aria-label="Open camera" title="Open camera" disabled={disabled}
      onClick={() => camera.current?.click()}><Camera size={19} /></button>
    <input type="file" hidden ref={camera} capture="environment" accept={imageTypes.join(",")} aria-label="Take photo"
      onChange={event => pick(event.currentTarget)} />
  </>
}
