import { describe, expect, it } from 'vitest'
import { AcpConfig } from './acp-schema'

describe('AcpConfig', () => {
  it('keeps a model whose agent sends its own malformed efforts field', () => {
    const config = AcpConfig.parse({ id: 'model', category: 'model', name: 'Model', currentValue: 'a', options: [{ value: 'a', name: 'A', efforts: [{ value: 'high' }] }, { value: 'b', name: 'B', efforts: ['low'] }] })
    expect(config.options).toEqual([{ value: 'a', name: 'A' }, { value: 'b', name: 'B', efforts: ['low'] }])
  })
})
