/*
 * Copyright 2026, Salesforce, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { expect } from 'chai';
import { terminalMessage } from '../../src/ux/flowVersionText.js';

describe('terminalMessage', () => {
  it('decodes named HTML5 entities in message prose', () => {
    expect(terminalMessage('Can&apos;t delete &quot;Invoice&quot; &amp; Order &copy; &NotEqualTilde;')).to.equal(
      'Can\'t delete "Invoice" & Order © ≂̸'
    );
  });

  it('decodes decimal and hexadecimal numeric entities', () => {
    expect(terminalMessage('Can&#39;t delete &#x22;Invoice&#x22; &#128512;')).to.equal('Can\'t delete "Invoice" 😀');
  });

  it('decodes exactly one layer', () => {
    expect(terminalMessage('&amp;#39; &amp;lt; &amp;amp;')).to.equal('&#39; &lt; &amp;');
  });

  it('preserves literal less-than signs and markup as text', () => {
    expect(terminalMessage('1 < 2 && 3 > 2; <b>Invoice</b> &lt;i&gt;Order&lt;/i&gt;')).to.equal(
      '1 < 2 && 3 > 2; <b>Invoice</b> <i>Order</i>'
    );
  });

  it('preserves unknown entities and incomplete ampersand prose', () => {
    expect(terminalMessage('A & B &copy file &notanentity; &#39 &#x27')).to.equal(
      'A & B &copy file &notanentity; &#39 &#x27'
    );
  });

  it('removes terminal sequences and replaces control and format characters with spaces', () => {
    expect(terminalMessage('Red\u001b[31m text\nnext\tline\u202eend')).to.equal('Red text next line end');
  });

  it('sanitizes terminal sequences and controls introduced by entity decoding', () => {
    expect(terminalMessage('Red&#27;[31m text&#10;next&Tab;line&rlm;end')).to.equal('Red text next line end');
  });

  it('converts non-string message values to text', () => {
    expect(terminalMessage(42)).to.equal('42');
    expect(terminalMessage(null)).to.equal('null');
    expect(terminalMessage(undefined)).to.equal('undefined');
  });
});
