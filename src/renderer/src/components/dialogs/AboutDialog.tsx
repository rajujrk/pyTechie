import { useEffect, useState } from 'react'
import { invoke } from '../../api'
import { Modal } from '../common'
import { closeModal, openModal } from './Ask'

const SITE = 'https://rajutechie.com'
type Info = { version?: string; electron?: string; chrome?: string; node?: string; platform?: string; userData?: string }

/** Product name, version, credits and copyright (the About dialog and Settings → About PyTechie). */
export function AboutContent({ details = true }: { details?: boolean }): JSX.Element {
  const [info, setInfo] = useState<Info>({})
  useEffect(() => {
    void invoke<Info>('app:info').then(setInfo, () => undefined)
  }, [])
  return (
    <div className="about col">
      <div className="row" style={{ gap: 14 }}>
        <div className="logo-mark">Pt</div>
        <div>
          <div className="about-name">PyTechie</div>
          <div className="dim">A modern Python &amp; AI/ML IDE</div>
          <div className="about-version">Version {info.version ?? '…'}</div>
        </div>
      </div>
      <div className="about-credits">
        Developed and crafted by <b>Rajkumar Jayakumar</b>
      </div>
      <div className="about-copy">
        © {new Date().getFullYear()}{' '}
        <a className="about-link" href={SITE} title={`Open ${SITE} in your browser`} onClick={(e) => { e.preventDefault(); void invoke('shell:openExternal', SITE) }}>
          rajutechie.com
        </a>
        . All rights reserved.
      </div>
      {details && (
        <div className="kbd-list selectable" style={{ fontSize: 12.5 }}>
          <span className="faint">Electron</span><span>{info.electron}</span>
          <span className="faint">Chromium</span><span>{info.chrome}</span>
          <span className="faint">Node.js</span><span>{info.node}</span>
          <span className="faint">Platform</span><span>{info.platform}</span>
          <span className="faint">Settings</span><span>{info.userData}</span>
        </div>
      )}
    </div>
  )
}

/** PyTechie → About PyTechie. */
export function showAbout(): void {
  openModal(
    <Modal title="About PyTechie" onClose={closeModal} width={460} footer={<><span className="spacer" /><button className="btn primary" autoFocus onClick={closeModal}>OK</button></>}>
      <AboutContent />
    </Modal>
  )
}
