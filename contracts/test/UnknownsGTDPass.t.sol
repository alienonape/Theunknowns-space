// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {UnknownsGTDPass} from "../src/UnknownsGTDPass.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

contract Sink {
    receive() external payable {}
}

contract Rejecter {
    receive() external payable {
        revert("no");
    }
}

contract Reenter {
    UnknownsGTDPass public pass;
    bool public tried;

    constructor(UnknownsGTDPass pass_) {
        pass = pass_;
    }

    receive() external payable {
        if (tried) return;
        tried = true;
        try pass.payToPlay{value: pass.PLAY_PRICE()}() {} catch {}
    }
}

contract UnknownsGTDPassTest is Test {
    uint256 internal constant MINTER_KEY = 0xA11CE;
    address internal constant OPENSEA = 0x3c10ff39F8E372c03e8Ed03b241655c1BB0ad2bA;
    address internal constant PAY_TREASURY = 0xf563fac20FE0f85E573fEFEe0013d5a2062A41d3;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal minter = vm.addr(MINTER_KEY);
    address internal consumer = makeAddr("consumer");
    address internal player = makeAddr("player");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal stranger = makeAddr("stranger");

    UnknownsGTDPass internal pass;

    event PlayPaid(address indexed player, uint256 indexed day, uint256 count);

    function setUp() public {
        pass = new UnknownsGTDPass(owner, treasury, minter);
        vm.deal(player, 100 ether);
        vm.deal(alice, 100 ether);
    }

    function test_constants_and_roles() public view {
        assertEq(pass.PLAY_PRICE(), 3.33 ether);
        assertEq(pass.owner(), owner);
        assertEq(pass.treasury(), treasury);
        assertEq(pass.minter(), minter);
        assertEq(pass.consumer(), address(0));
        assertEq(pass.dailyPlayCap(), 0);
        assertEq(pass.OPENSEA_OWNER(), OPENSEA);
        assertTrue(pass.locked(alice));
    }

    function test_openseaWalletIsOwnerWhenDeployedAsSuch() public {
        UnknownsGTDPass live = new UnknownsGTDPass(OPENSEA, PAY_TREASURY, minter);
        assertEq(live.owner(), OPENSEA);
        assertEq(live.treasury(), PAY_TREASURY);
    }

    function test_constructor_rejectsZero() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new UnknownsGTDPass(address(0), treasury, minter);
        vm.expectRevert(UnknownsGTDPass.ZeroAddress.selector);
        new UnknownsGTDPass(owner, treasury, address(0));
    }

    function test_paidPlaysUnlimited() public {
        uint256 price = pass.PLAY_PRICE();
        vm.startPrank(player);
        pass.payToPlay{value: price}();
        pass.payToPlay{value: price}();
        pass.payToPlay{value: price}();
        vm.stopPrank();
        assertEq(pass.playsByDay(player, pass.currentDay()), 3);
    }
    function test_recordFreePlayOncePerAlienToken() public {
        uint256 tokenId = 881;
        vm.mockCall(
            pass.ALIEN_ON_APE(),
            abi.encodeWithSelector(IERC721.ownerOf.selector, tokenId),
            abi.encode(alice)
        );

        vm.prank(stranger);
        vm.expectRevert(UnknownsGTDPass.NotMinter.selector);
        pass.recordFreePlay(tokenId, alice);

        vm.prank(minter);
        vm.expectRevert(abi.encodeWithSelector(UnknownsGTDPass.NotAlienOwner.selector, tokenId, bob));
        pass.recordFreePlay(tokenId, bob);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        pass.setAlienSnapshotBlock(12_345_678);

        vm.prank(owner);
        pass.setAlienSnapshotBlock(12_345_678);
        assertEq(pass.alienSnapshotBlock(), 12_345_678);

        vm.prank(minter);
        pass.recordFreePlay(tokenId, alice);
        assertTrue(pass.freePlayUsed(tokenId));

        vm.prank(minter);
        vm.expectRevert(abi.encodeWithSelector(UnknownsGTDPass.FreePlayAlreadyUsed.selector, tokenId));
        pass.recordFreePlay(tokenId, alice);
    }

    function test_payToPlay_exactAmountForwardsAndEmits() public {
        uint256 price = pass.PLAY_PRICE();
        uint256 day = pass.currentDay();
        uint256 treasuryBefore = treasury.balance;

        vm.expectEmit(true, true, false, true);
        emit PlayPaid(player, day, 1);

        vm.prank(player);
        pass.payToPlay{value: price}();

        assertEq(pass.playsByDay(player, day), 1);
        assertEq(treasury.balance, treasuryBefore + price);
        assertEq(address(pass).balance, 0);
        assertEq(player.balance, 100 ether - price);
    }

    function test_payToPlay_rejectsWrongAmount(uint96 value) public {
        vm.assume(uint256(value) != pass.PLAY_PRICE());
        vm.deal(player, uint256(value));
        vm.prank(player);
        vm.expectRevert(abi.encodeWithSelector(UnknownsGTDPass.WrongPayment.selector, uint256(value), pass.PLAY_PRICE()));
        pass.payToPlay{value: uint256(value)}();
        assertEq(pass.playsByDay(player, pass.currentDay()), 0);
    }

    function test_payToPlay_holdsFundsWhenTreasuryUnset() public {
        vm.prank(owner);
        pass.setTreasury(address(0));
        uint256 price = pass.PLAY_PRICE();
        vm.prank(player);
        pass.payToPlay{value: price}();
        assertEq(address(pass).balance, price);

        address dest = makeAddr("dest");
        vm.prank(owner);
        pass.withdraw(dest);
        assertEq(dest.balance, price);
        assertEq(address(pass).balance, 0);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        pass.withdraw(dest);
    }

    function test_payToPlay_failedForwardDoesNotCount() public {
        Rejecter rejecter = new Rejecter();
        vm.prank(owner);
        pass.setTreasury(address(rejecter));
        uint256 before = player.balance;
        uint256 price = pass.PLAY_PRICE();
        vm.prank(player);
        vm.expectRevert(UnknownsGTDPass.TransferFailed.selector);
        pass.payToPlay{value: price}();
        assertEq(pass.playsByDay(player, pass.currentDay()), 0);
        assertEq(player.balance, before);
        assertEq(address(pass).balance, 0);
    }

    function test_payToPlay_reentrancyDoesNotDoubleCount() public {
        Reenter reenter = new Reenter(pass);
        vm.prank(owner);
        pass.setTreasury(address(reenter));
        uint256 price = pass.PLAY_PRICE();
        vm.prank(player);
        pass.payToPlay{value: price}();
        assertTrue(reenter.tried());
        assertEq(pass.playsByDay(player, pass.currentDay()), 1);
        assertEq(pass.playsByDay(address(reenter), pass.currentDay()), 0);
        assertEq(address(reenter).balance, pass.PLAY_PRICE());
    }

    function test_directTransferIsRejected() public {
        vm.prank(player);
        (bool ok,) = address(pass).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(address(pass).balance, 0);
    }

    // ------------------------------------------------------------------ helpers

    function _sign(UnknownsGTDPass target, address to, uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        return _signWith(MINTER_KEY, target, to, nonce, deadline);
    }

    function _signWith(uint256 key, UnknownsGTDPass target, address to, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, target.claimDigest(to, nonce, deadline));
        return abi.encodePacked(r, s, v);
    }

    function _issue(address to, uint256 n) internal {
        for (uint256 i = 0; i < n; ++i) {
            vm.prank(minter);
            pass.mintPass(to);
        }
    }

    // ------------------------------------------------------------------ issue + roles

    function test_mint_rolesAndBatch() public {
        vm.prank(stranger);
        vm.expectRevert(UnknownsGTDPass.NotMinter.selector);
        pass.mintPass(alice);

        vm.prank(owner);
        vm.expectRevert(UnknownsGTDPass.NotMinter.selector);
        pass.mintPass(alice);

        vm.prank(minter);
        pass.mintPass(alice);
        assertEq(pass.passesOf(alice), 1);
        assertEq(pass.receivedOf(alice), 1);

        address[] memory tos = new address[](3);
        tos[0] = alice;
        tos[1] = bob;
        tos[2] = carol;
        vm.prank(minter);
        pass.batchMint(tos);
        assertEq(pass.passesOf(alice), 2);
        assertEq(pass.passesOf(carol), 1);
        assertEq(pass.totalIssued(), 4);

        address[] memory big = new address[](51);
        for (uint256 i = 0; i < big.length; ++i) big[i] = address(uint160(i + 1));
        vm.prank(minter);
        vm.expectRevert(UnknownsGTDPass.BatchTooLarge.selector);
        pass.batchMint(big);

        vm.prank(minter);
        vm.expectRevert(UnknownsGTDPass.ZeroAddress.selector);
        pass.mintPass(address(0));
    }

    // ------------------------------------------------------------------ wallet limit (10)

    function test_cap_tenthOk_eleventhReverts_mintPass() public {
        _issue(alice, 9);
        assertTrue(pass.canReceive(alice, 1));
        vm.prank(minter);
        pass.mintPass(alice); // 10th
        assertEq(pass.passesOf(alice), 10);
        assertFalse(pass.canReceive(alice, 1));
        vm.prank(minter);
        vm.expectRevert(UnknownsGTDPass.PassLimit.selector);
        pass.mintPass(alice); // 11th
        assertEq(pass.passesOf(alice), 10);
        // other wallets are unaffected
        vm.prank(minter);
        pass.mintPass(bob);
        assertEq(pass.passesOf(bob), 1);
    }

    function test_cap_batchMint_allOrNothing() public {
        _issue(alice, 9);
        address[] memory tos = new address[](3);
        tos[0] = bob;
        tos[1] = alice; // 10th: ok
        tos[2] = alice; // 11th: reverts whole batch
        vm.prank(minter);
        vm.expectRevert(UnknownsGTDPass.PassLimit.selector);
        pass.batchMint(tos);
        assertEq(pass.passesOf(bob), 0);
        assertEq(pass.passesOf(alice), 9);

        address[] memory ten = new address[](1);
        ten[0] = alice;
        vm.prank(minter);
        pass.batchMint(ten);
        assertEq(pass.passesOf(alice), 10);
    }

    function test_cap_claimPass() public {
        uint256 deadline = block.timestamp + 1 days;
        for (uint256 i = 0; i < 10; ++i) {
            bytes memory sig = _sign(pass, player, i, deadline);
            vm.prank(player);
            pass.claimPass(deadline, sig);
        }
        assertEq(pass.passesOf(player), 10);
        bytes memory eleventh = _sign(pass, player, 10, deadline);
        vm.prank(player);
        vm.expectRevert(UnknownsGTDPass.PassLimit.selector);
        pass.claimPass(deadline, eleventh);
        assertEq(pass.claimNonce(player), 10);
    }

    function test_cap_mixedPathsShareOneLimit() public {
        _issue(alice, 5);
        address[] memory tos = new address[](4);
        for (uint256 i = 0; i < 4; ++i) tos[i] = alice;
        vm.prank(minter);
        pass.batchMint(tos); // 9
        uint256 deadline = block.timestamp + 1 days;
        bytes memory sig = _sign(pass, alice, 0, deadline);
        vm.prank(alice);
        pass.claimPass(deadline, sig); // 10
        vm.prank(minter);
        vm.expectRevert(UnknownsGTDPass.PassLimit.selector);
        pass.mintPass(alice);
    }

    function test_cap_burnDoesNotReopenLimit() public {
        vm.prank(owner);
        pass.setConsumer(consumer);
        _issue(alice, 10);
        vm.prank(consumer);
        pass.consume(alice, 4);
        vm.prank(owner);
        pass.burn(alice, 1);
        assertEq(pass.passesOf(alice), 5);
        assertEq(pass.receivedOf(alice), 10);
        vm.prank(minter);
        vm.expectRevert(UnknownsGTDPass.PassLimit.selector);
        pass.mintPass(alice);
    }

    function testFuzz_cap_neverExceedsTen(uint8 attempts) public {
        uint256 ok;
        for (uint256 i = 0; i < attempts; ++i) {
            vm.prank(minter);
            try pass.mintPass(alice) {
                ok++;
            } catch {}
        }
        assertEq(ok, attempts < 10 ? attempts : 10);
        assertLe(pass.receivedOf(alice), 10);
    }

    // ------------------------------------------------------------------ no transfer path

    function test_noTransferPath() public {
        _issue(alice, 1);
        vm.startPrank(alice);
        vm.expectRevert(UnknownsGTDPass.NotTransferable.selector);
        pass.transferFrom(alice, bob, 1);
        vm.expectRevert(UnknownsGTDPass.NotTransferable.selector);
        pass.safeTransferFrom(alice, bob, 1);
        vm.expectRevert(UnknownsGTDPass.NotTransferable.selector);
        pass.approve(bob, 1);
        vm.expectRevert(UnknownsGTDPass.NotTransferable.selector);
        pass.setApprovalForAll(bob, true);
        vm.stopPrank();
        assertEq(pass.passesOf(alice), 1);
        assertEq(pass.passesOf(bob), 0);
    }

    function test_notAnNftNoMarketplaceSurface() public view {
        // ERC-165 / ERC-721 / tokenURI are absent on purpose: nothing for a marketplace to index.
        (bool ok,) = address(pass).staticcall(abi.encodeWithSignature("supportsInterface(bytes4)", bytes4(0x80ac58cd)));
        assertFalse(ok);
        (ok,) = address(pass).staticcall(abi.encodeWithSignature("tokenURI(uint256)", uint256(1)));
        assertFalse(ok);
        (ok,) = address(pass).staticcall(abi.encodeWithSignature("ownerOf(uint256)", uint256(1)));
        assertFalse(ok);
    }

    // ------------------------------------------------------------------ consume (burn)

    function test_consume_onlyConsumerBurns() public {
        _issue(alice, 3);
        vm.prank(consumer);
        vm.expectRevert(UnknownsGTDPass.NotConsumer.selector);
        pass.consume(alice, 1);

        vm.prank(owner);
        pass.setConsumer(consumer);
        vm.prank(stranger);
        vm.expectRevert(UnknownsGTDPass.NotConsumer.selector);
        pass.consume(alice, 1);

        vm.prank(consumer);
        pass.consume(alice, 2);
        assertEq(pass.passesOf(alice), 1);
        assertEq(pass.totalBurned(), 2);

        vm.prank(consumer);
        vm.expectRevert(abi.encodeWithSelector(UnknownsGTDPass.InsufficientPasses.selector, 1, 2));
        pass.consume(alice, 2);

        vm.prank(consumer);
        vm.expectRevert(UnknownsGTDPass.ZeroQuantity.selector);
        pass.consume(alice, 0);
    }

    // ------------------------------------------------------------------ claims

    function test_signedClaim_replayAndSkippedNonce() public {
        uint256 deadline = block.timestamp + 1 days;
        bytes memory sig = _sign(pass, player, 0, deadline);
        vm.prank(player);
        pass.claimPass(deadline, sig);
        assertEq(pass.passesOf(player), 1);

        vm.prank(player);
        vm.expectRevert(UnknownsGTDPass.InvalidSignature.selector);
        pass.claimPass(deadline, sig);

        bytes memory skipped = _sign(pass, player, 5, deadline);
        vm.prank(player);
        vm.expectRevert(UnknownsGTDPass.InvalidSignature.selector);
        pass.claimPass(deadline, skipped);
    }

    function test_signedClaim_wrongSignerExpiryAndOtherContract() public {
        uint256 deadline = block.timestamp + 1 days;
        bytes memory wrong = _signWith(0xBEEF, pass, alice, 0, deadline);
        vm.prank(alice);
        vm.expectRevert(UnknownsGTDPass.InvalidSignature.selector);
        pass.claimPass(deadline, wrong);

        uint256 expired = block.timestamp - 1;
        bytes memory stale = _sign(pass, alice, 0, expired);
        vm.prank(alice);
        vm.expectRevert(UnknownsGTDPass.ClaimExpired.selector);
        pass.claimPass(expired, stale);

        UnknownsGTDPass other = new UnknownsGTDPass(owner, treasury, minter);
        bytes memory foreign = _sign(pass, carol, 0, deadline);
        vm.prank(carol);
        vm.expectRevert(UnknownsGTDPass.InvalidSignature.selector);
        other.claimPass(deadline, foreign);
    }

    function test_pause_blocksIssueAndConsume_ownerBurnWorks() public {
        _issue(alice, 2);
        vm.startPrank(owner);
        pass.setConsumer(consumer);
        pass.pause();
        vm.stopPrank();
        vm.prank(minter);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        pass.mintPass(alice);
        vm.prank(consumer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        pass.consume(alice, 1);
        vm.prank(owner);
        pass.burn(alice, 1);
        assertEq(pass.passesOf(alice), 1);
    }

    function test_roleSetters() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        pass.setMinter(stranger);
        vm.startPrank(owner);
        vm.expectRevert(UnknownsGTDPass.ZeroAddress.selector);
        pass.setMinter(address(0));
        vm.expectRevert(UnknownsGTDPass.ZeroAddress.selector);
        pass.setConsumer(address(0));
        pass.setConsumer(consumer);
        pass.setTreasury(bob);
        vm.stopPrank();
        assertEq(pass.consumer(), consumer);
        assertEq(pass.treasury(), bob);
    }
}
