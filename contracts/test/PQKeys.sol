// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Reference WOTS+ signer written plainly in Solidity for tests. Mirrors cli/lib/wots.mjs byte for byte:
///   pubSeed = keccak256("CORVEE-PQ-PUB" ++ seed ++ uint32 nonce)
///   sk[i]   = keccak256("CORVEE-PQ-SK" ++ seed ++ uint32 nonce ++ uint8 i)
///   chain   = WotsVerifier masks with leaf = nonce; pqKey = keccak256(pubSeed ++ pk[0..66])
library PQKeys {
    function pubSeedOf(bytes32 seed, uint256 nonce) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("CORVEE-PQ-PUB", seed, uint32(nonce)));
    }

    function sk(bytes32 seed, uint256 nonce, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("CORVEE-PQ-SK", seed, uint32(nonce), uint8(i)));
    }

    function chain(bytes32 x, uint256 leaf, uint256 i, uint256 from, uint256 to, bytes32 pubSeed)
        internal
        pure
        returns (bytes32)
    {
        for (uint256 j = from; j < to; ++j) {
            bytes32 m = keccak256(abi.encode(pubSeed, (leaf << 16) | (i << 8) | j));
            x = keccak256(abi.encode(pubSeed, x ^ m));
        }
        return x;
    }

    function digits(bytes32 h) internal pure returns (uint8[67] memory d) {
        uint256 csum;
        for (uint256 i; i < 64; ++i) {
            d[i] = uint8((uint256(h) >> (252 - 4 * i)) & 0xf);
            csum += 15 - d[i];
        }
        d[64] = uint8((csum >> 8) & 0xf);
        d[65] = uint8((csum >> 4) & 0xf);
        d[66] = uint8(csum & 0xf);
    }

    /// The key hash for (seed, nonce): an account key or a cancel key (nonce 0).
    function keyOf(bytes32 seed, uint256 nonce) internal pure returns (bytes32) {
        bytes32 ps = pubSeedOf(seed, nonce);
        bytes memory buf = abi.encodePacked(ps);
        for (uint256 i; i < 67; ++i) {
            buf = abi.encodePacked(buf, chain(sk(seed, nonce, i), nonce, i, 0, 15, ps));
        }
        return keccak256(buf);
    }

    function sign(bytes32 seed, uint256 nonce, bytes32 msgHash) internal pure returns (bytes32[67] memory sig) {
        bytes32 ps = pubSeedOf(seed, nonce);
        uint8[67] memory d = digits(msgHash);
        for (uint256 i; i < 67; ++i) {
            sig[i] = chain(sk(seed, nonce, i), nonce, i, 0, d[i], ps);
        }
    }
}
