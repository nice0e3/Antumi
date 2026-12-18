import net from 'node:net'

const blocked = net.BlockList ? new net.BlockList() : null
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]
] as const) blocked?.addSubnet(ip, bits)
for (const [ip, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]
] as const) blocked?.addSubnet(ip, bits, 'ipv6')

const globalV6 = net.BlockList ? new net.BlockList() : null
globalV6?.addSubnet('2000::', 3, 'ipv6')
export const publicAddressesSupported = blocked !== null

export function publicNetworkAddress(address: string): boolean {
  if (!blocked || !globalV6) return false
  const family = net.isIP(address)
  if (family === 4) return !blocked.check(address)
  return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}
