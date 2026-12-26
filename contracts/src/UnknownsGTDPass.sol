// SPDX-License-Identifier: MIT
//
//                                           ################
//                                        ######################
//                                      ##########      ##########
//                                     #######              #######
//                                  ########                  ########
//                             ############                     ###########
//                      ##################                      ##################
//                 ################ ######                      ###### ################
//           ######################  #####                      #####  ######################
//      ##################################                      ##################################
//               ###########################                  ###########################
//                                   #########              #########
//                                      ##########      ##########
//                                        ######################
//                                           ################
//
//                                    A  O  A     S  T  U  D  I  O
//
pragma solidity ^0.8.24;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title UnknownsGTDPass (v2, soulbound ledger)
/// @notice Mint Pass ledger for The Unknowns. MINT PASS = FREE MINT: one pass is burned for one Unknown.
/// @dev Not deployed by this repository.
///      v2 (Nov 10 2026) is deliberately NOT an ERC-721: no Transfer events, no tokenURI, no
///      name/symbol, no approvals. Marketplaces have nothing to index or list, and a pass can
///      never move between wallets. A pass is a counter on the holder's address.
///      Every issue path (mintPass, batchMint, claimPass) goes through {_issue}, which applies a
///      lifetime per-wallet limit on passes RECEIVED. Burning (consume / owner burn) never lowers
///      the received count, so it cannot reopen the limit. There is no transfer path.
///      The Unknowns mint contract is the `consumer` and burns passes through {consume}.
///      Visitor plays pay exactly 3.33 APE through {payToPlay} (legacy; the site prices plays in USD
///      off-chain and does not call it). One lifetime free play is recorded per Alien token id.
contract UnknownsGTDPass is Ownable, Pausable, ReentrancyGuard, EIP712 {
    /// @dev Exactly 3.33 * 1e18 wei. Legacy on-chain play price, unused by the site.
    uint256 public constant PLAY_PRICE = 3.33 ether;

    uint256 public constant MAX_BATCH = 50;

    /// @dev Lifetime passes a wallet can ever receive. Private on purpose (not exposed as a getter).
    uint256 private constant WALLET_LIMIT = 10;

    /// @notice OpenSea-verified wallet. Deploy so `owner()` equals this address.
    address public constant OPENSEA_OWNER = 0x3c10ff39F8E372c03e8Ed03b241655c1BB0ad2bA;

    /// @notice Alien on Ape. Free plays are checked with `ownerOf` and stored per token id.
    address public constant ALIEN_ON_APE = 0xF32Af230cB32dB30E81dcc8fc88B88DBE989cae6;

    bytes32 public constant CLAIM_TYPEHASH = keccak256("Claim(address to,uint256 nonce,uint256 deadline)");

    address public treasury;
    address public minter;
    address public consumer;
    /// @notice Paid plays per wallet per UTC day. Always zero (unlimited).
    uint256 public dailyPlayCap;
    /// @notice Block the backend should use when it reads Alien ownership off-chain.
    uint256 public alienSnapshotBlock;

    uint256 public totalIssued;
    uint256 public totalBurned;

    /// @dev Unburned passes held by a wallet.
    mapping(address account => uint256 count) private _balance;
    /// @dev Lifetime passes received by a wallet. Never decreases.
    mapping(address account => uint256 count) private _received;

    mapping(uint256 alienTokenId => bool used) public freePlayUsed;
    mapping(address player => mapping(uint256 day => uint256 count)) public playsByDay;
    mapping(address account => uint256 nonce) public claimNonce;

    event PlayPaid(address indexed player, uint256 indexed day, uint256 count);
    event TreasurySet(address indexed treasury);
    event MinterSet(address indexed minter);
    event ConsumerSet(address indexed consumer);
    event DailyPlayCapSet(uint256 cap);
    event PassIssued(address indexed to);
    event PassConsumed(address indexed holder, uint256 quantity, address indexed by);
    event PassBurned(address indexed holder, uint256 quantity);
    event Withdrawn(address indexed to, uint256 amount);
    event FreePlayRecorded(uint256 indexed alienTokenId, address indexed holder, uint256 snapshotBlock);
    event AlienSnapshotBlockSet(uint256 blockNumber);

    error ZeroAddress();
    error ZeroQuantity();
    error WrongPayment(uint256 sent, uint256 expected);
    error NotMinter();
    error NotConsumer();
    error NotTransferable();
    error InsufficientPasses(uint256 held, uint256 needed);
    error PassLimit();
    error InvalidSignature();
    error ClaimExpired();
    error BatchTooLarge();
    error TransferFailed();
    error FreePlayAlreadyUsed(uint256 alienTokenId);
    error NotAlienOwner(uint256 alienTokenId, address holder);

    modifier onlyMinter() {
        if (msg.sender != minter) revert NotMinter();
        _;
    }

    /// @param initialOwner Wallet OpenSea should show. Use {OPENSEA_OWNER}.
    /// @param treasury_ Receives play payments. Zero keeps funds here for {withdraw}.
    /// @param minter_ Backend signer allowed to issue passes and to sign claims.
    constructor(address initialOwner, address treasury_, address minter_)
        Ownable(initialOwner)
        EIP712("UnknownsGTDPass", "2")
    {
        if (initialOwner == address(0) || minter_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        minter = minter_;
        emit TreasurySet(treasury_);
        emit MinterSet(minter_);
        emit DailyPlayCapSet(0);
    }

    // ------------------------------------------------------------------ reads

    /// @notice Unburned passes held by `account`.
    function passesOf(address account) external view returns (uint256) {
        return _balance[account];
    }

    /// @notice Lifetime passes `account` has received (burned ones included).
    function receivedOf(address account) external view returns (uint256) {
        return _received[account];
    }

    /// @notice True when `account` can still receive `quantity` more passes.
    function canReceive(address account, uint256 quantity) external view returns (bool) {
        return _received[account] + quantity <= WALLET_LIMIT;
    }

    /// @notice Always true. A pass can never be transferred (ERC-5192 style signal).
    function locked(address) external pure returns (bool) {
        return true;
    }

    function currentDay() public view returns (uint256) {
        return block.timestamp / 1 days;
    }

    // ------------------------------------------------------------------ plays (legacy)

    function payToPlay() external payable nonReentrant whenNotPaused {
        if (msg.value != PLAY_PRICE) revert WrongPayment(msg.value, PLAY_PRICE);
        uint256 day = currentDay();
        uint256 count = playsByDay[msg.sender][day] + 1;
        playsByDay[msg.sender][day] = count;
        emit PlayPaid(msg.sender, day, count);

        address to = treasury;
        if (to != address(0)) {
            (bool ok,) = to.call{value: msg.value}("");
            if (!ok) revert TransferFailed();
        }
    }

    function withdraw(address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = address(this).balance;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(to, amount);
    }

    // ------------------------------------------------------------------ issue

    function mintPass(address to) external onlyMinter whenNotPaused {
        _issue(to);
    }

    /// @dev All-or-nothing: one wallet over its limit reverts the whole batch.
    function batchMint(address[] calldata tos) external onlyMinter whenNotPaused {
        if (tos.length > MAX_BATCH) revert BatchTooLarge();
        for (uint256 i = 0; i < tos.length; ++i) {
            _issue(tos[i]);
        }
    }

    /// @notice Winner-claimed pass. `minter` signs the EIP-712 claim for msg.sender.
    function claimPass(uint256 deadline, bytes calldata signature) external whenNotPaused {
        if (block.timestamp > deadline) revert ClaimExpired();
        uint256 nonce = claimNonce[msg.sender];
        address signer = ECDSA.recover(claimDigest(msg.sender, nonce, deadline), signature);
        if (signer != minter) revert InvalidSignature();
        claimNonce[msg.sender] = nonce + 1;
        _issue(msg.sender);
    }

    function claimDigest(address to, uint256 nonce, uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, to, nonce, deadline)));
    }

    // ------------------------------------------------------------------ burn

    /// @notice The Unknowns mint contract burns `quantity` passes held by `holder`.
    function consume(address holder, uint256 quantity) external whenNotPaused {
        if (consumer == address(0) || msg.sender != consumer) revert NotConsumer();
        _burnPasses(holder, quantity);
        emit PassConsumed(holder, quantity, msg.sender);
    }

    /// @notice Owner escape hatch (bad issue). Does not lower the lifetime received count.
    function burn(address holder, uint256 quantity) external onlyOwner {
        _burnPasses(holder, quantity);
        emit PassBurned(holder, quantity);
    }

    // ------------------------------------------------------------------ transfers: none

    /// @notice Passes never move. Kept so any wallet or tool that tries gets a clear revert.
    function transferFrom(address, address, uint256) external pure {
        revert NotTransferable();
    }

    function safeTransferFrom(address, address, uint256) external pure {
        revert NotTransferable();
    }

    function approve(address, uint256) external pure {
        revert NotTransferable();
    }

    function setApprovalForAll(address, bool) external pure {
        revert NotTransferable();
    }

    // ------------------------------------------------------------------ admin

    function setTreasury(address treasury_) external onlyOwner {
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function setMinter(address minter_) external onlyOwner {
        if (minter_ == address(0)) revert ZeroAddress();
        minter = minter_;
        emit MinterSet(minter_);
    }

    function setConsumer(address consumer_) external onlyOwner {
        if (consumer_ == address(0)) revert ZeroAddress();
        consumer = consumer_;
        emit ConsumerSet(consumer_);
    }

    function setAlienSnapshotBlock(uint256 blockNumber) external onlyOwner {
        alienSnapshotBlock = blockNumber;
        emit AlienSnapshotBlockSet(blockNumber);
    }

    function recordFreePlay(uint256 alienTokenId, address holder) external onlyMinter whenNotPaused {
        if (holder == address(0)) revert ZeroAddress();
        if (freePlayUsed[alienTokenId]) revert FreePlayAlreadyUsed(alienTokenId);
        address ownerNow = IERC721(ALIEN_ON_APE).ownerOf(alienTokenId);
        if (ownerNow != holder) revert NotAlienOwner(alienTokenId, holder);
        freePlayUsed[alienTokenId] = true;
        emit FreePlayRecorded(alienTokenId, holder, alienSnapshotBlock);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------ internal

    function _issue(address to) internal {
        if (to == address(0)) revert ZeroAddress();
        uint256 got = _received[to];
        if (got >= WALLET_LIMIT) revert PassLimit();
        _received[to] = got + 1;
        _balance[to] += 1;
        totalIssued += 1;
        emit PassIssued(to);
    }

    function _burnPasses(address holder, uint256 quantity) internal {
        if (quantity == 0) revert ZeroQuantity();
        uint256 held = _balance[holder];
        if (held < quantity) revert InsufficientPasses(held, quantity);
        _balance[holder] = held - quantity;
        totalBurned += quantity;
    }
}
