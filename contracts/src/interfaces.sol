// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Verified external addresses and read interfaces for Robinhood
///         Chain (4663). INTERFACES AND CONSTANTS ONLY: nothing in Velta
///         calls these yet, nothing is wired to VCredit, and no transaction
///         was made while checking them.
///
///         Verification, 2026-12-17, one read-only RPC batch at block
///         139,832,993 (eth_chainId = 4663), against official sources:
///
///         ERC-8004 — the official erc-8004/erc-8004-contracts README
///         (commit b9e466c) lists "Robinhood Chain Mainnet" with the two
///         canonical CREATE2 addresses below. On-chain: code present
///         (130 bytes each, i.e. proxies), Identity answers
///         name()="AgentIdentity", symbol()="AGENT", getVersion()="2.0.0";
///         Reputation answers getVersion()="2.0.0". The EIP is still Draft,
///         the registries are upgradeable proxies, and the official README
///         publishes NO Validation Registry address for 4663 (that part of
///         the spec is under active revision), so none is written here even
///         if code exists at a guessed CREATE2 address. Treat the registry
///         as an optional external directory, never as proof an agent is
///         trustworthy; re-read version/implementation before relying on it.
///
///         Morpho — morpho-org/sdks PR #841 (merged) registers chain 4663
///         from the morpho-org/deployments address book: Morpho Blue and
///         VaultV2Factory below (4663 is Vault V2 only, no MetaMorpho V1
///         factory). Morpho's own docs name the Steakhouse USDG Vault V2 on
///         4663. On-chain: Blue code 15,582 bytes, owner() =
///         0x060595638692de6ccd47ca04094f1772d3d39728; factory code 23,124
///         bytes and isVaultV2(Steakhouse USDG) = true; that vault's
///         asset() is USDG 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168
///         (symbol "USDG", 6 decimals), name()="Steakhouse USDG".
///         No individual Morpho Blue market (loan/collateral/oracle/IRM/
///         LLTV) was selected or verified for Velta, so no market id or
///         MarketParams is written here.
///
///         Why there is still no yield adapter implementation: lending
///         VCredit reserves breaks its locked 1:1 property. A Morpho Vault
///         V2 position is shares in a curated vault — withdrawal depends on
///         idle plus liquidity-adapter assets, gates can restrict share or
///         asset movement, curator/allocator roles and fees can change
///         within the vault's rules, and a market shortfall lands on share
///         holders. Who bears that shortfall, what liquidity buffer stays
///         idle, and whether the operator may lawfully invest customer
///         funds are decisions the operator has not made. An adapter written
///         before those answers would be a custodial contract in search of
///         a policy, so this file stops at the verified interface.
library VerifiedRobinhood {
    address internal constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address internal constant ERC8004_IDENTITY = 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432;
    address internal constant ERC8004_REPUTATION = 0x8004BAa17C55a88189AE136b182e5fdA19dE9b63;
    // No ERC-8004 Validation address: none officially published for 4663.
    address internal constant MORPHO_BLUE = 0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010;
    address internal constant MORPHO_VAULT_V2_FACTORY = 0x0FBad98595b0186dA120E41f77C102beb49f803c;
    address internal constant STEAKHOUSE_USDG_VAULT_V2 = 0xBeEff033F34C046626B8D0A041844C5d1A5409dd;
}

/// @notice ERC-8004 Identity, read side only (official README/spec surface:
///         ERC-721 + URIStorage, getMetadata, getAgentWallet). The write
///         side (register/setAgentURI/setAgentWallet) is intentionally not
///         declared: Velta has no order to register an agent or sign
///         anything.
interface IERC8004Identity {
    function ownerOf(uint256 agentId) external view returns (address);
    function tokenURI(uint256 agentId) external view returns (string memory);
    function getAgentWallet(uint256 agentId) external view returns (address);
    function getMetadata(uint256 agentId, string memory metadataKey) external view returns (bytes memory);
    function getVersion() external view returns (string memory);
}

/// @notice ERC-8004 Reputation. Only getVersion() is declared: it is the
///         one read confirmed on-chain here. The feedback reads
///         (readFeedback/readAllFeedback/getSummary) must be copied from
///         the official ABI in erc-8004-contracts/abis at integration time,
///         not reconstructed from prose, because their tuple types are
///         exactly the kind of detail that gets guessed wrong.
interface IERC8004Reputation {
    function getVersion() external view returns (string memory);
}

interface IMorphoVaultV2Factory {
    function isVaultV2(address vault) external view returns (bool);
}

/// @notice Morpho Vault V2 user surface, from Morpho's official Vault V2
///         contract reference (docs.morpho.org). ERC-4626-shaped, with one
///         trap worth naming: Vault V2's maxDeposit/maxMint/maxWithdraw/
///         maxRedeem ALWAYS return 0 (confirmed on-chain for maxWithdraw
///         on the Steakhouse USDG vault). They are declared here so nobody
///         "discovers" them later and sizes a withdrawal with them;
///         withdrawable liquidity must be computed from vault state, and a
///         transaction above the real limit reverts.
interface IMorphoVaultV2 {
    function asset() external view returns (address);
    function totalAssets() external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function convertToShares(uint256 assets) external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function previewDeposit(uint256 assets) external view returns (uint256);
    function previewWithdraw(uint256 assets) external view returns (uint256);
    function previewRedeem(uint256 shares) external view returns (uint256);
    function maxWithdraw(address) external pure returns (uint256); // always 0 on Vault V2
    function deposit(uint256 assets, address onBehalf) external returns (uint256 shares);
    function withdraw(uint256 assets, address receiver, address onBehalf) external returns (uint256 shares);
    function redeem(uint256 shares, address receiver, address onBehalf) external returns (uint256 assets);
}
