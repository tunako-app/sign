import { Inject, Injectable } from '@nestjs/common';
import { formatUrn } from '@tunako/contracts';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';

/** `urn:tunako:<org>:sign:signrequest:<id>`, and the Drive URNs this app cites. */
@Injectable()
export class Urns {
  constructor(@Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig) {}

  request = (id: string) => formatUrn({ org: this.cfg.org, app: 'sign', type: 'signrequest', id });
  driveFile = (id: string) => formatUrn({ org: this.cfg.org, app: 'drive', type: 'file', id });
  driveFolder = (id: string) => formatUrn({ org: this.cfg.org, app: 'drive', type: 'folder', id });
  /** A link that opens the request in the web app. */
  requestUrl = (id: string) => `${this.cfg.appUrls.sign.replace(/\/$/, '')}/requests/${id}`;
  signingUrl = (token: string) => `${this.cfg.appUrls.sign.replace(/\/$/, '')}/s/${token}`;
}
